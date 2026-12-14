/**
 * The posting service against a real Postgres, as the API's non-superuser role (Phase 2 Step 2.4 PR A; spec §7.1,
 * §7.4). No routes yet: each business document gets its route in the step that owns it, so these tests call the
 * service with a signed-in caller. AC-07, AC-09, AC-14, AC-18; the database side is in packages/db
 * posting.db.test.ts.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AppRole } from '@hola/domain'
import { baseUnits, type StockDocument } from '@hola/rules'
import { createDb, ensureApiLoginRole, withTenant } from '@hola/db'
import type { Caller } from '../identity/caller.ts'
import { verifyAuditChain } from '../audit/service.ts'
import { InventoryError, postReplayedSale, postStock, reverseStock, type PostingResult } from './posting.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const owner = createDb(url, { max: 1 }).client
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_postingsvc'
apiUrl.password = 'hola_api_postingsvc_pw'
let api: ReturnType<typeof createDb>['client']
const ids: Record<string, string> = {}
const callers: Record<string, Caller> = {}

function caller(org: string, userId: string, assignments: Array<{ role: AppRole; premisesId: string | null }>): Caller {
  return {
    organizationId: org,
    userId,
    authUserId: randomUUID(),
    sessionId: randomUUID(),
    name: 'Test',
    username: null,
    access: { userId, assignments },
    roles: [...new Set(assignments.map((a) => a.role))],
    mfa: { required: false, enabled: false },
    passwordChangeRequired: false,
    sessionExpiresAt: new Date(Date.now() + 3_600_000),
  }
}

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = createDb(apiUrl.toString(), { max: 6 }).client
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Posting svc ' + org}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    ids[`org_${org}`] = o!.id
    for (const k of ['one', 'two']) {
      const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
        values (${o!.id}, ${le!.id}, ${'K' + randomUUID().slice(0, 6)}, ${k}, 'Retail Pharmacy') returning id`
      ids[`${k}_${org}`] = p!.id
      for (const [loc, kind, sellable] of [['store', 'Store', true], ['quar', 'Quarantine', false]] as const) {
        const [l] = await owner`insert into stock_locations (organization_id, premises_id, name, kind, sellable)
          values (${o!.id}, ${p!.id}, ${loc}, ${kind}, ${sellable}) returning id`
        ids[`${loc}_${k}_${org}`] = l!.id
      }
    }
    const [prod] = await owner`insert into master_products (organization_id, generic_name, base_unit, demo) values (${o!.id}, 'Demo ibuprofen 200 mg', 'tablet', true) returning id`
    ids[`product_${org}`] = prod!.id
  }
  const people: Array<[string, 'a' | 'b', AppRole, string | null]> = [
    ['owner_a', 'a', 'Owner', null],
    ['gm_one', 'a', 'General Manager', 'one_a'],
    ['pic_one', 'a', 'Superintendent / PIC', 'one_a'],
    ['inv_two', 'a', 'Inventory Officer', 'two_a'],
    ['cash_one', 'a', 'Cashier', 'one_a'],
    ['owner_b', 'b', 'Owner', null],
  ]
  for (const [k, org, role, premises] of people) {
    const orgId = ids[`org_${org}`]!
    const [u] = await owner`insert into users (organization_id, full_name) values (${orgId}, ${k}) returning id`
    const premisesId = premises ? ids[premises]! : null
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${orgId}, ${u!.id}, ${role}, ${premisesId})`
    ids[`user_${k}`] = u!.id
    callers[k] = caller(orgId, u!.id, [{ role, premisesId }])
  }
  // pic_one is the pharmacist in charge at premises one, with a verified Pharmacist credential there: releasing
  // stock from quarantine needs both (Step 2.5, decided 14 Dec 2026). Fictional demo data.
  const doc = randomUUID()
  await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${doc}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${ids.org_a! + '/' + doc}, ${ids.user_pic_one!})`
  await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
    values (${ids.org_a!}, ${ids.user_pic_one!}, ${ids.one_a!}, 'Pharmacist', 'DEMO-PH-1', 'Fictional council (demo)', 'Verified', '2030-12-31', ${doc}, ${ids.user_owner_a!})`
  const [term] = await owner`insert into terminals (organization_id, premises_id, register_code, label, created_by)
    values (${ids.org_a!}, ${ids.one_a!}, 'R1', 'Counter 1', ${ids.user_owner_a!}) returning id`
  ids.terminal_a = term!.id
})

afterAll(async () => {
  await api?.end()
  await owner.end()
})

const deps = () => ({ sql: api })

async function batch(over: { expiry?: string; status?: string } = {}, org = 'a'): Promise<string> {
  const [b] = await owner`insert into stock_batches (organization_id, product_id, batch_number, expiry, status)
    values (${ids[`org_${org}`]!}, ${ids[`product_${org}`]!}, ${'B-' + randomUUID().slice(0, 8)}, ${over.expiry ?? '2028-06-30'}, ${over.status ?? 'Available'}) returning id`
  return b!.id as string
}

const post = (who: string, document: StockDocument, key = randomUUID()) =>
  postStock(deps(), callers[who]!, { idempotencyKey: key, documentId: 'DOC-' + key.slice(0, 6), document })
const receive = (who: string, batchId: string, quantity: number, location = 'store_one_a', key = randomUUID()) =>
  post(who, { kind: 'purchase_receipt', lines: [{ batchId, locationId: ids[location]!, quantity }] }, key)
const adjust = (who: string, batchId: string, quantity: number, location = 'store_one_a') =>
  post(who, { kind: 'adjustment', reason: 'Count correction', lines: [{ batchId, locationId: ids[location]!, quantity }] })
const move = (who: string, kind: 'quarantine' | 'release', batchId: string, quantity: number, from: string, to: string, key = randomUUID()) =>
  post(who, { kind, reason: kind === 'quarantine' ? 'Damaged packaging' : 'Checked by the pharmacist', from: ids[from]!, to: ids[to]!, lines: [{ batchId, quantity }] }, key)

let sequence = 1
/** A sale event as sync replay records it: a replayed sale is posted only for one of these (migration 0023). */
async function saleEvent(occurredAt: string, actor = ids.user_cash_one!): Promise<string> {
  const id = randomUUID()
  await owner`insert into offline_sync_events (event_id, organization_id, terminal_id, sequence, schema_version, event_type, payload, status, outcome,
      premises_id, actor_user_id, occurred_at, synced_by_user_id)
    values (${id}, ${ids.org_a!}, ${ids.terminal_a!}, ${sequence++}, 1, 'sale.committed', '{}'::jsonb, 'pending', '{}'::jsonb,
      ${ids.one_a!}, ${actor}, ${occurredAt}, ${actor})`
  return id
}
const replaySale = (eventId: string, occurredAt: string, lines: Array<{ batchId: string; quantity: number }>, actor = ids.user_cash_one!) =>
  withTenant(api, ids.org_a!, (t) =>
    postReplayedSale(t, { organizationId: ids.org_a!, userId: actor, role: 'Cashier', terminalId: ids.terminal_a! }, {
      eventId,
      documentId: 'SALE-' + eventId.slice(0, 6),
      occurredAt,
      lines: lines.map((l) => ({ ...l, locationId: ids.store_one_a! })),
    }),
  )

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    if (e instanceof InventoryError) return { status: e.status, code: e.code, line: e.line }
    throw e
  }
  throw new Error('expected an InventoryError')
}
const onHand = async (batchId: string, location = 'store_one_a') =>
  Number((await owner`select coalesce(sum(on_hand), 0) as n from stock_balances where batch_id = ${batchId} and location_id = ${ids[location]!}`)[0]!.n)
const audits = (postingId: string) =>
  withTenant(api, ids.org_a!, (t) => t`select action, actor_user_id, reason, premises_id from audit_events where entity_type = 'stock_posting' and entity_id = ${postingId} order by chain_position`)

describe('AC-14, AC-18: posting a document', () => {
  it('posts a receipt as one posting with its movements, audited once; the same request again returns it unchanged', async () => {
    const b = await batch()
    const key = randomUUID()
    const first = await receive('gm_one', b, 100, 'store_one_a', key)
    expect(first).toMatchObject({ replayed: false, documentType: 'purchase_receipt', movements: [{ lineNo: 1, movementType: 'purchase_receipt', batchId: b, quantity: 100 }] })
    const again = await receive('gm_one', b, 100, 'store_one_a', key)
    expect(again).toEqual({ ...first, replayed: true })
    expect(await onHand(b)).toBe(100)
    expect((await audits(first.postingId)).map((a) => [a.action, a.actor_user_id, a.premises_id])).toEqual([['inventory.posted', ids.user_gm_one, ids.one_a]])
  })

  it('the same key for a different document is refused', async () => {
    const b = await batch()
    const key = randomUUID()
    await receive('gm_one', b, 10, 'store_one_a', key)
    expect(await failure(receive('gm_one', b, 11, 'store_one_a', key))).toMatchObject({ status: 409, code: 'idempotency_key_reused' })
  })

  it('two identical requests at the same time give one posting, and both get it', async () => {
    const b = await batch()
    const key = randomUUID()
    const [x, y] = await Promise.all([receive('gm_one', b, 9, 'store_one_a', key), receive('gm_one', b, 9, 'store_one_a', key)])
    expect(x.postingId).toBe(y.postingId)
    expect(x.movements).toEqual(y.movements)
    expect(await onHand(b)).toBe(9)
    expect(await audits(x.postingId)).toHaveLength(1)
  })

  it('a retry is answered from the posting even if the batch has changed since (the original outcome stands)', async () => {
    const b = await batch()
    await receive('gm_one', b, 5, 'quar_one_a')
    const key = randomUUID()
    const released = await move('pic_one', 'release', b, 2, 'quar_one_a', 'store_one_a', key)
    await owner`update stock_batches set status = 'Recalled' where id = ${b}`
    expect(await move('pic_one', 'release', b, 2, 'quar_one_a', 'store_one_a', key)).toEqual({ ...released, replayed: true })
    expect(await onHand(b)).toBe(2)
  })

  it('an online posting happens at the server\'s time', async () => {
    const r = await receive('owner_a', await batch(), 1)
    expect(Math.abs(Date.parse(r.occurredAt) - Date.now())).toBeLessThan(60_000)
  })
})

describe('business checks come first (packages/rules postingProblems)', () => {
  it('a sale is never posted here: the sale flow runs the sale gates and posts it (Phase 4)', async () => {
    const b = await batch()
    await receive('owner_a', b, 5)
    expect(await failure(post('owner_a', { kind: 'sale', lines: [{ batchId: b, locationId: ids.store_one_a!, quantity: 1 }] }))).toMatchObject({ status: 400, code: 'posting_kind_not_allowed' })
    expect(await onHand(b)).toBe(5)
  })

  it('AC-07: an expired, recalled or quarantined batch is never released back to sellable stock', async () => {
    for (const over of [{ expiry: '2020-01-01' }, { status: 'Recalled' }, { status: 'Quarantined' }]) {
      const b = await batch(over)
      await receive('owner_a', b, 3, 'quar_one_a')
      expect(await failure(move('pic_one', 'release', b, 1, 'quar_one_a', 'store_one_a'))).toEqual({ status: 400, code: 'batch_not_sellable', line: 1 })
    }
  })

  it('refuses invalid quantities, unknown locations and batches, malformed documents, and a missing key or document id', async () => {
    const b = await batch()
    expect(await failure(receive('owner_a', b, 0))).toMatchObject({ status: 400, code: 'quantity_invalid', line: 1 })
    expect(await failure(receive('owner_a', randomUUID(), 1))).toMatchObject({ status: 400, code: 'batch_unknown' })
    const line = { batchId: b, locationId: ids.store_one_a!, quantity: 1 }
    expect(await failure(postStock(deps(), callers.owner_a!, { idempotencyKey: '', documentId: 'x', document: { kind: 'purchase_receipt', lines: [line] } }))).toMatchObject({ status: 400, code: 'posting_invalid' })
    expect(await failure(postStock(deps(), callers.owner_a!, { idempotencyKey: randomUUID(), documentId: '', document: { kind: 'purchase_receipt', lines: [line] } }))).toMatchObject({ status: 400, code: 'posting_invalid' })
    for (const document of [{ kind: 'adjustment', lines: [line] }, { kind: 'purchase_receipt', lines: [{ ...line, extra: 1 }] }, { kind: 'transfer', lines: [line] }, { kind: 'purchase_receipt' }]) {
      expect(await failure(postStock(deps(), callers.owner_a!, { idempotencyKey: randomUUID(), documentId: 'x', document: document as never }))).toMatchObject({ status: 400, code: 'posting_invalid' })
    }
  })

  it('not enough stock is a conflict; nothing is posted', async () => {
    const b = await batch()
    await receive('owner_a', b, 2)
    expect(await failure(adjust('owner_a', b, -3))).toEqual({ status: 409, code: 'insufficient_stock', line: undefined })
    expect(await onHand(b)).toBe(2)
  })

  it('quarantine moves stock out of sellable stock as one posting of two lines, never to another premises', async () => {
    const b = await batch()
    await receive('owner_a', b, 10)
    const r = await move('gm_one', 'quarantine', b, 4, 'store_one_a', 'quar_one_a')
    expect(r.movements.map((m) => [m.locationId, m.quantity])).toEqual([
      [ids.store_one_a, -4],
      [ids.quar_one_a, 4],
    ])
    expect([await onHand(b), await onHand(b, 'quar_one_a')]).toEqual([6, 4])
    expect(await failure(move('owner_a', 'quarantine', b, 1, 'store_one_a', 'quar_two_a'))).toMatchObject({ status: 400, code: 'location_not_allowed' })
  })
})

describe('permissions: the role a document needs, held at that premises (canPostStock, decided 14 Dec 2026)', () => {
  it('a General Manager posts at their premises only; the Owner anywhere; another organization finds nothing', async () => {
    const b = await batch()
    expect(await failure(receive('gm_one', b, 1, 'store_two_a'))).toMatchObject({ status: 403, code: 'not_permitted' })
    await receive('owner_a', b, 1, 'store_two_a')
    await receive('gm_one', b, 1, 'store_one_a')
    // Row-level security: organization B's session cannot see A's location or batch.
    expect(await failure(receive('owner_b', b, 1, 'store_one_a'))).toMatchObject({ status: 400, code: 'location_unknown' })
  })

  it('an Inventory Officer receives and quarantines at their premises, but cannot adjust, release or reverse', async () => {
    const b = await batch()
    const received = await receive('inv_two', b, 5, 'store_two_a')
    await move('inv_two', 'quarantine', b, 1, 'store_two_a', 'quar_two_a')
    expect(await failure(adjust('inv_two', b, -1, 'store_two_a'))).toMatchObject({ status: 403, code: 'not_permitted' })
    expect(await failure(move('inv_two', 'release', b, 1, 'quar_two_a', 'store_two_a'))).toMatchObject({ status: 403, code: 'not_permitted' })
    expect(await failure(reverseStock(deps(), callers.inv_two!, { idempotencyKey: randomUUID(), postingId: received.postingId, reason: 'Posted in error' }))).toMatchObject({ status: 403, code: 'not_permitted' })
  })

  it('a Cashier posts nothing here; the pharmacist in charge adjusts and releases at their premises; a General Manager cannot release', async () => {
    const b = await batch()
    expect(await failure(receive('cash_one', b, 1))).toMatchObject({ status: 403, code: 'not_permitted' })
    await receive('gm_one', b, 1, 'quar_one_a')
    expect(await failure(move('gm_one', 'release', b, 1, 'quar_one_a', 'store_one_a'))).toMatchObject({ status: 403, code: 'not_permitted' })
    await receive('pic_one', b, 3, 'quar_one_a')
    await move('pic_one', 'release', b, 3, 'quar_one_a', 'store_one_a')
    await adjust('pic_one', b, -1)
    expect(await onHand(b)).toBe(2)
    expect(await onHand(b, 'quar_one_a')).toBe(1)
  })
})

describe('AC-14: a posting is corrected by reversing it whole, with a reason', () => {
  it('reverses every line, audited with the reason; a retry returns it; a second reversal is refused', async () => {
    const b = await batch()
    const posted = await receive('gm_one', b, 12)
    const key = randomUUID()
    const rev = await reverseStock(deps(), callers.gm_one!, { idempotencyKey: key, postingId: posted.postingId, reason: 'Wrong batch received' })
    expect(rev).toMatchObject({ replayed: false, documentType: 'reversal', reversesPostingId: posted.postingId, movements: [{ movementType: 'reversal', quantity: -12, reversesMovementId: posted.movements[0]!.id }] })
    expect(await reverseStock(deps(), callers.gm_one!, { idempotencyKey: key, postingId: posted.postingId, reason: 'Wrong batch received' })).toEqual({ ...rev, replayed: true })
    expect(await failure(reverseStock(deps(), callers.gm_one!, { idempotencyKey: randomUUID(), postingId: posted.postingId, reason: 'Again' }))).toMatchObject({ status: 409, code: 'reversal_not_allowed' })
    expect(await failure(reverseStock(deps(), callers.gm_one!, { idempotencyKey: randomUUID(), postingId: rev.postingId, reason: 'Undo the undo' }))).toMatchObject({ status: 409, code: 'reversal_not_allowed' })
    expect(await onHand(b)).toBe(0)
    expect((await audits(rev.postingId)).map((a) => [a.action, a.reason, a.premises_id])).toEqual([['inventory.reversed', 'Wrong batch received', ids.one_a]])
  })

  it('needs a reason; refuses one that would make a balance negative; a manager from another premises cannot reverse', async () => {
    const b = await batch()
    const posted = await receive('gm_one', b, 10)
    expect(await failure(reverseStock(deps(), callers.gm_one!, { idempotencyKey: randomUUID(), postingId: posted.postingId, reason: ' ' }))).toMatchObject({ status: 400, code: 'reason_required' })
    expect(await failure(reverseStock(deps(), callers.inv_two!, { idempotencyKey: randomUUID(), postingId: posted.postingId, reason: 'Posted in error' }))).toMatchObject({ status: 403, code: 'not_permitted' })
    await adjust('gm_one', b, -8)
    expect(await failure(reverseStock(deps(), callers.gm_one!, { idempotencyKey: randomUUID(), postingId: posted.postingId, reason: 'Posted in error' }))).toMatchObject({ status: 409, code: 'insufficient_stock' })
  })

  it('a sale is never reversed here: a return or a void corrects it (Phase 4)', async () => {
    const b = await batch()
    await receive('owner_a', b, 5)
    const occurredAt = new Date(Date.now() - 600_000).toISOString()
    const sale = await replaySale(await saleEvent(occurredAt), occurredAt, [{ batchId: b, quantity: 1 }])
    expect(await failure(reverseStock(deps(), callers.owner_a!, { idempotencyKey: randomUUID(), postingId: sale.postingId, reason: 'Customer changed mind' }))).toMatchObject({ status: 409, code: 'reversal_not_allowed' })
  })

  it('an unknown posting, or another organization\'s, is not found', async () => {
    const b = await batch()
    const posted = await receive('gm_one', b, 3)
    expect(await failure(reverseStock(deps(), callers.owner_b!, { idempotencyKey: randomUUID(), postingId: posted.postingId, reason: 'Posted in error' }))).toMatchObject({ status: 404, code: 'posting_not_found' })
    expect(await failure(reverseStock(deps(), callers.owner_a!, { idempotencyKey: randomUUID(), postingId: randomUUID(), reason: 'Posted in error' }))).toMatchObject({ status: 404, code: 'posting_not_found' })
  })
})

describe('a replayed offline sale (used by sync replay from Phase 4)', () => {
  it('keeps the counter\'s time and may go negative; the shortfall shows as an exception (spec §7.4)', async () => {
    const b = await batch()
    await receive('gm_one', b, 1)
    const occurredAt = new Date(Date.now() - 1_800_000).toISOString()
    const r: PostingResult = await replaySale(await saleEvent(occurredAt), occurredAt, [{ batchId: b, quantity: 3 }])
    expect(r.occurredAt).toBe(occurredAt)
    expect(await onHand(b)).toBe(-2)
    const ex = await withTenant(api, ids.org_a!, (t) => t`select on_hand from negative_stock_exceptions where batch_id = ${b}`)
    expect(ex.map((e) => e.on_hand)).toEqual([-2])
    expect((await audits(r.postingId)).map((a) => [a.action, a.actor_user_id, a.premises_id])).toEqual([['inventory.posted', ids.user_cash_one, ids.one_a]])
  })

  it('AC-09: a sale of one box of 20 and three tablets takes 23 base units from the same batch', async () => {
    const b = await batch()
    await receive('owner_a', b, 50)
    const box = { code: 'BOX', label: 'Box', factor: 20 }
    const tablet = { code: 'TAB', label: 'Tablet', factor: 1 }
    const occurredAt = new Date(Date.now() - 60_000).toISOString()
    const r = await replaySale(await saleEvent(occurredAt), occurredAt, [
      { batchId: b, quantity: baseUnits(1, box as never) },
      { batchId: b, quantity: baseUnits(3, tablet as never) },
    ])
    expect(r.movements.map((m) => [m.batchId, m.quantity])).toEqual([
      [b, -20],
      [b, -3],
    ])
    expect(await onHand(b)).toBe(27)
  })

  it('needs a recorded sale event and a time with its offset', async () => {
    const b = await batch()
    await receive('owner_a', b, 5)
    const occurredAt = new Date(Date.now() - 60_000).toISOString()
    expect(await failure(replaySale(randomUUID(), occurredAt, [{ batchId: b, quantity: 1 }]))).toMatchObject({ status: 400, code: 'posting_invalid' })
    expect(await failure(replaySale(await saleEvent(occurredAt), occurredAt.replace('Z', ''), [{ batchId: b, quantity: 1 }]))).toMatchObject({ status: 400, code: 'posting_invalid' })
    expect(await onHand(b)).toBe(5)
  })
})

describe('audit (AC-27)', () => {
  it('postings and reversals are in the chain, which still verifies', async () => {
    const report = await withTenant(api, ids.org_a!, (t) => verifyAuditChain(t, ids.org_a!))
    expect(report.ok).toBe(true)
  })
})
