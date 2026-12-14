/**
 * Inventory routes against a real Postgres, as the API's non-superuser role (Phase 2 Step 2.5 PR A, decided
 * 14 Dec 2026, provisional until the superintendent pharmacist signs off; spec §7.2, §7.5; AC-07, AC-14):
 * batches (create, status with history), stock documents (opening stock, adjustment, quarantine, release,
 * reversal) and the inventory a premises holds, by batch and location, in five columns that always add up.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, ensureApiLoginRole, withTenant } from '@hola/db'
import { buildApp } from '../../app.ts'
import { inMemorySyncStore } from '../sync/store.ts'
import { createStaffLogin } from '../identity/service.ts'
import { verifyAuditChain } from '../audit/service.ts'
import { client, PW, type Jar } from '../../test-support/http.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const ORIGIN = 'http://localhost:5173'
const run = randomBytes(3).toString('hex')
const owner = createDb(url, { max: 1 }).client
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_invroutes'
apiUrl.password = 'hola_api_invroutes_pw'
let api: ReturnType<typeof createDb>['client']
let app: ReturnType<typeof buildApp>
const ids: Record<string, string> = {}
const { call, session } = client(() => app, ORIGIN)
const jars: Record<string, Jar> = {}

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = createDb(apiUrl.toString(), { max: 4 }).client
  app = buildApp({
    sync: { store: inMemorySyncStore(), authenticate: async () => null },
    identity: {
      sql: api,
      config: { secret: 'test-secret-test-secret-test-secret-0123456789', baseURL: 'http://localhost:3001', trustedOrigins: [ORIGIN], rateLimit: false, breachedPasswordCheck: false },
      audit: { record: () => {} },
    },
  })
  await app.ready()
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name, login_code) values (${'Inventory ' + org}, ${'i' + org + run}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    ids[`org_${org}`] = o!.id
    for (const k of ['one', 'two']) {
      const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
        values (${o!.id}, ${le!.id}, ${'V' + k.slice(0, 1).toUpperCase() + org.toUpperCase() + run}, ${k + ' ' + org}, 'Retail Pharmacy') returning id`
      ids[`${k}_${org}`] = p!.id
      for (const [loc, kind, sellable] of [['store', 'Store', true], ['quar', 'Quarantine', false]] as const) {
        const [l] = await owner`insert into stock_locations (organization_id, premises_id, name, kind, sellable) values (${o!.id}, ${p!.id}, ${loc + ' ' + k}, ${kind}, ${sellable}) returning id`
        ids[`${loc}_${k}_${org}`] = l!.id
      }
    }
    const [prod] = await owner`insert into master_products (organization_id, generic_name, strength, base_unit, demo) values (${o!.id}, 'Demo paracetamol', '500 mg', 'tablet', true) returning id`
    ids[`product_${org}`] = prod!.id
  }
  const people: Array<[string, 'a' | 'b', string, string[]]> = [
    ['owner_a', 'a', 'Owner', []],
    ['gm_one', 'a', 'General Manager', ['one_a']],
    ['pic_one', 'a', 'Superintendent / PIC', ['one_a']],
    ['pic_both', 'a', 'Superintendent / PIC', ['one_a', 'two_a']],
    ['nocred_one', 'a', 'Superintendent / PIC', ['one_a']],
    ['inv_one', 'a', 'Inventory Officer', ['one_a']],
    ['cash_one', 'a', 'Cashier', ['one_a']],
    ['gm_two', 'a', 'General Manager', ['two_a']],
    ['owner_b', 'b', 'Owner', []],
  ]
  const identity = app.identity!
  for (const [k, org, role, premises] of people) {
    const orgId = ids[`org_${org}`]!
    const [u] = await owner`insert into users (organization_id, full_name) values (${orgId}, ${k}) returning id`
    for (const p of premises.length ? premises : [null]) {
      await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${orgId}, ${u!.id}, ${role}, ${p ? ids[p]! : null})`
    }
    ids[`user_${k}`] = u!.id
    const r = await createStaffLogin(
      { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false },
      { organizationId: orgId, userId: u!.id, staffNumber: k.replace(/_/g, '-'), name: k, password: PW },
    )
    jars[k] = await session(r.login, ['Owner', 'General Manager', 'Superintendent / PIC'].includes(role))
  }
  // Verified Pharmacist credentials at the premises where each pharmacist is in charge (fictional demo data).
  for (const [who, premises] of [['pic_one', 'one_a'], ['pic_both', 'one_a'], ['pic_both', 'two_a']] as const) {
    const doc = randomUUID()
    await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
      values (${doc}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${ids.org_a! + '/' + doc}, ${ids[`user_${who}`]!})`
    await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
      values (${ids.org_a!}, ${ids[`user_${who}`]!}, ${ids[premises]!}, 'Pharmacist', ${'DEMO-' + randomUUID().slice(0, 8)}, 'Fictional council (demo)', 'Verified', '2030-12-31', ${doc}, ${ids.user_owner_a!})`
  }
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

const I = '/v1/inventory'
type Err = { error: { code: string } }
type Batch = { id: string; batchNumber: string; expiry: string; status: string }
type Row = { batch: Batch; location: { id: string; sellable: boolean }; onHand: number; buckets: { physical: number; available: number; reserved: number; quarantined: number; expired: number } }
const code = (r: { json: () => unknown }) => (r.json() as Err).error.code

const newBatch = (who: string, body: object) => call('POST', `${I}/batches`, { jar: jars[who]!, body: { productId: ids.product_a, ...body } })
async function batch(expiry = '2028-06-30'): Promise<Batch> {
  const res = await newBatch('inv_one', { batchNumber: 'L-' + randomUUID().slice(0, 8), expiry })
  expect(res.statusCode).toBe(201)
  return (res.json() as { batch: Batch }).batch
}
const post = (who: string, document: object, key = randomUUID()) =>
  call('POST', `${I}/postings`, { jar: jars[who]!, body: { idempotencyKey: key, documentId: 'DOC-' + key.slice(0, 6), document } })
const opening = (who: string, batchId: string, quantity: number, location = 'store_one_a') =>
  post(who, { kind: 'opening_stock', lines: [{ batchId, locationId: ids[location]!, quantity }] })
const status = (who: string, batchId: string, from: string, to: string, reason = 'Checked on the shelf', reference?: string, key = randomUUID()) =>
  call('POST', `${I}/batches/${batchId}/status`, { jar: jars[who]!, body: { idempotencyKey: key, from, to, reason, ...(reference ? { reference } : {}) } })
const inventory = (who: string, premises: string) => call('GET', `${I}/premises/${ids[premises]!}`, { jar: jars[who]! })

describe('batches (spec §7.2)', () => {
  it('an Inventory Officer creates a batch; the same number and expiry again returns it; a different expiry is refused', async () => {
    const number = 'LOT-' + randomUUID().slice(0, 6)
    const first = await newBatch('inv_one', { batchNumber: number, expiry: '2028-03-31' })
    expect(first.statusCode).toBe(201)
    const created = (first.json() as { batch: Batch; created: boolean })
    expect(created).toMatchObject({ created: true, batch: { batchNumber: number, expiry: '2028-03-31', status: 'Available' } })
    const again = await newBatch('gm_one', { batchNumber: number, expiry: '2028-03-31' })
    expect([again.statusCode, (again.json() as { batch: Batch; created: boolean }).batch.id, (again.json() as { created: boolean }).created]).toEqual([200, created.batch.id, false])
    expect(code(await newBatch('gm_one', { batchNumber: number, expiry: '2028-04-30' }))).toBe('batch_expiry_mismatch')
  })

  it('a Cashier cannot create a batch; a number with spaces around it, or an impossible expiry, is refused', async () => {
    expect((await newBatch('cash_one', { batchNumber: 'L-1', expiry: '2028-03-31' })).statusCode).toBe(403)
    expect(code(await newBatch('inv_one', { batchNumber: ' L-1', expiry: '2028-03-31' }))).toBe('batch_number_invalid')
    expect((await newBatch('inv_one', { batchNumber: 'L-1', expiry: '2028-02-30' })).statusCode).toBe(400)
  })

  it('another organization cannot use our product', async () => {
    expect(code(await newBatch('owner_b', { batchNumber: 'L-X', expiry: '2028-03-31' }))).toBe('product_not_found')
  })
})

describe('opening stock (owner\'s review of PR #37)', () => {
  it('once per batch and location; again after reversing it', async () => {
    const b = await batch()
    const first = await opening('gm_one', b.id, 20)
    expect(first.statusCode).toBe(200)
    expect(code(await opening('gm_one', b.id, 5))).toBe('opening_stock_not_allowed')
    const posting = (first.json() as { postingId: string }).postingId
    const rev = await call('POST', `${I}/postings/${posting}/reverse`, { jar: jars.gm_one!, body: { idempotencyKey: randomUUID(), reason: 'Counted the wrong shelf' } })
    expect(rev.statusCode).toBe(200)
    expect((await opening('gm_one', b.id, 18)).statusCode).toBe(200)
  })

  it('an Inventory Officer cannot post opening stock or adjustments; sales and receipts are not posted here', async () => {
    const b = await batch()
    expect((await opening('inv_one', b.id, 5)).statusCode).toBe(403)
    expect(code(await post('gm_one', { kind: 'sale', lines: [{ batchId: b.id, locationId: ids.store_one_a, quantity: 1 }] }))).toBe('posting_kind_not_allowed')
    expect(code(await post('gm_one', { kind: 'purchase_receipt', lines: [{ batchId: b.id, locationId: ids.store_one_a, quantity: 1 }] }))).toBe('posting_kind_not_allowed')
  })
})

describe('AC-07: inventory by batch and location, in five columns that always add up', () => {
  it('available, quarantined (location or batch status) and expired stock each in their column', async () => {
    const ok = await batch()
    const expired = await batch('2026-01-31')
    const recalled = await batch()
    await opening('gm_one', ok.id, 30)
    await opening('gm_one', expired.id, 4)
    await opening('gm_one', recalled.id, 6)
    expect((await status('pic_one', recalled.id, 'Available', 'Recalled', 'Manufacturer recall notice')).statusCode).toBe(200)
    expect(
      (await post('inv_one', { kind: 'quarantine', reason: 'Damaged packaging', from: ids.store_one_a, to: ids.quar_one_a, lines: [{ batchId: ok.id, quantity: 5 }] })).statusCode,
    ).toBe(200)
    const res = await inventory('gm_one', 'one_a')
    expect(res.statusCode).toBe(200)
    const rows = (res.json() as { rows: Row[] }).rows
    const of = (b: Batch, location: string) => rows.find((r) => r.batch.id === b.id && r.location.id === ids[location])!.buckets
    expect(of(ok, 'store_one_a')).toEqual({ physical: 25, available: 25, reserved: 0, quarantined: 0, expired: 0 })
    expect(of(ok, 'quar_one_a')).toEqual({ physical: 5, available: 0, reserved: 0, quarantined: 5, expired: 0 })
    expect(of(expired, 'store_one_a')).toEqual({ physical: 4, available: 0, reserved: 0, quarantined: 0, expired: 4 })
    expect(of(recalled, 'store_one_a')).toEqual({ physical: 6, available: 0, reserved: 0, quarantined: 6, expired: 0 })
    for (const r of rows) expect(r.buckets.physical).toBe(r.buckets.available + r.buckets.reserved + r.buckets.quarantined + r.buckets.expired)
  })

  it('staff read the inventory of their own premises only; another organization finds nothing', async () => {
    expect((await inventory('gm_two', 'one_a')).statusCode).toBe(403)
    expect((await inventory('cash_one', 'one_a')).statusCode).toBe(200)
    expect((await inventory('owner_b', 'one_a')).statusCode).toBe(404)
  })
})

describe('batch status (decided 14 Dec 2026, provisional): organization-wide, unblocked only by the pharmacist in charge everywhere it is held', () => {
  it('the whole batch is blocked or recalled only by the Owner or the pharmacist where it is held; others quarantine stock; history kept', async () => {
    const b = await batch()
    await opening('gm_one', b.id, 10)
    // An Inventory Officer or General Manager moves stock to quarantine at their premises instead (reviews of PR A).
    expect((await status('inv_one', b.id, 'Available', 'Quarantined', 'Damaged packaging seen')).statusCode).toBe(403)
    expect((await status('gm_one', b.id, 'Available', 'Damaged', 'Crushed carton')).statusCode).toBe(403)
    const key = randomUUID()
    expect((await status('pic_one', b.id, 'Available', 'Quarantined', 'Damaged packaging seen', undefined, key)).statusCode).toBe(200)
    // AC-18: a retry with the same key returns the batch as it is, with one audit record; a stale form is refused.
    expect((await status('pic_one', b.id, 'Available', 'Quarantined', 'Damaged packaging seen', undefined, key)).statusCode).toBe(200)
    const audited = await withTenant(api, ids.org_a!, (t) => t`select 1 from audit_events where action = 'inventory.batch_status_changed' and entity_id = ${b.id}`)
    expect(audited).toHaveLength(1)
    expect(code(await status('owner_a', b.id, 'Available', 'Recalled', 'Recall notice'))).toBe('batch_changed')
    expect((await status('owner_a', b.id, 'Quarantined', 'Recalled', 'Manufacturer recall', 'TMDA-RC-2026-001')).statusCode).toBe(200)
    expect(code(await status('owner_a', b.id, 'Recalled', 'Available', 'Back on the shelf'))).toBe('batch_move_not_allowed')
    const detail = (await call('GET', `${I}/batches/${b.id}`, { jar: jars.gm_one! })).json() as {
      holdings: Array<{ premisesId: string; onHand: number }>
      history: Array<{ fromStatus: string | null; toStatus: string; reference: string | null }>
    }
    expect(detail.history.map((h) => [h.fromStatus, h.toStatus, h.reference])).toEqual([
      [null, 'Available', null],
      ['Available', 'Quarantined', null],
      ['Quarantined', 'Recalled', 'TMDA-RC-2026-001'],
    ])
    // AC-15 (located): where it is held now, with quantities.
    expect(detail.holdings.map((h) => [h.premisesId, h.onHand])).toEqual([[ids.one_a, 10]])
    // The history names people and reasons: not for a Cashier.
    expect((await call('GET', `${I}/batches/${b.id}`, { jar: jars.cash_one! })).statusCode).toBe(403)
  })

  it('non-negotiable 6: release needs the pharmacist in charge with a credential at every premises holding it', async () => {
    const b = await batch()
    await opening('gm_one', b.id, 5)
    await opening('gm_two', b.id, 5, 'store_two_a')
    expect((await status('pic_one', b.id, 'Available', 'Suspended', 'Supplier query')).statusCode).toBe(200)
    for (const who of ['owner_a', 'gm_one', 'nocred_one', 'pic_one']) {
      const res = await status(who, b.id, 'Suspended', 'Available', 'Supplier confirmed')
      expect([who, res.statusCode]).toEqual([who, 403])
    }
    expect((await status('pic_both', b.id, 'Suspended', 'Available', 'Supplier confirmed')).statusCode).toBe(200)
  })

  it('held at one premises: its pharmacist in charge releases it', async () => {
    const b = await batch()
    await opening('gm_one', b.id, 5)
    await status('pic_one', b.id, 'Available', 'Quarantined', 'Damaged packaging seen')
    expect((await status('pic_one', b.id, 'Quarantined', 'Available', 'Checked: packaging only')).statusCode).toBe(200)
  })
})

describe('moving stock out of a quarantine location (decided 14 Dec 2026)', () => {
  it('an Inventory Officer quarantines; only the pharmacist in charge with a credential there releases', async () => {
    const b = await batch()
    await opening('gm_one', b.id, 8)
    const move = (who: string, kind: string, from: string, to: string) =>
      post(who, { kind, reason: kind === 'quarantine' ? 'Damaged packaging' : 'Checked: packaging only', from: ids[from], to: ids[to], lines: [{ batchId: b.id, quantity: 3 }] })
    expect((await move('inv_one', 'quarantine', 'store_one_a', 'quar_one_a')).statusCode).toBe(200)
    for (const who of ['gm_one', 'owner_a', 'nocred_one', 'inv_one']) {
      const res = await move(who, 'release', 'quar_one_a', 'store_one_a')
      expect([who, res.statusCode]).toEqual([who, 403])
    }
    expect((await move('pic_one', 'release', 'quar_one_a', 'store_one_a')).statusCode).toBe(200)
  })

  it('reversing a quarantine is a release: refused to a General Manager, allowed to the pharmacist in charge (reviews of PR A, H1)', async () => {
    const b = await batch()
    await opening('gm_one', b.id, 8)
    const q = await post('inv_one', { kind: 'quarantine', reason: 'Damaged packaging', from: ids.store_one_a, to: ids.quar_one_a, lines: [{ batchId: b.id, quantity: 3 }] })
    const posting = (q.json() as { postingId: string }).postingId
    const reverse = (who: string) => call('POST', `${I}/postings/${posting}/reverse`, { jar: jars[who]!, body: { idempotencyKey: randomUUID(), reason: 'Quarantined by mistake' } })
    expect((await reverse('gm_one')).statusCode).toBe(403)
    expect((await reverse('owner_a')).statusCode).toBe(403)
    expect((await reverse('pic_one')).statusCode).toBe(200)
  })

  it('no adjustment in a quarantine location: stock leaves it only by a release (reviews of PR A)', async () => {
    const b = await batch()
    await opening('gm_one', b.id, 8)
    await post('inv_one', { kind: 'quarantine', reason: 'Damaged packaging', from: ids.store_one_a, to: ids.quar_one_a, lines: [{ batchId: b.id, quantity: 3 }] })
    const adjust = await post('gm_one', { kind: 'adjustment', reason: 'Count correction', lines: [{ batchId: b.id, locationId: ids.quar_one_a, quantity: -3 }] })
    expect(code(adjust)).toBe('location_not_allowed')
  })

  it('a repeat of a posting is answered only to someone who may post it (security review L5)', async () => {
    const b = await batch()
    const key = randomUUID()
    const body = { kind: 'adjustment', reason: 'Count correction', lines: [{ batchId: b.id, locationId: ids.store_one_a, quantity: 2 }] }
    expect((await post('gm_one', body, key)).statusCode).toBe(200)
    expect((await post('cash_one', body, key)).statusCode).toBe(403)
  })
})

describe('audit (AC-27)', () => {
  it('batch creation, status changes and postings are in the chain, which still verifies', async () => {
    const actions = await withTenant(api, ids.org_a!, (t) => t`select distinct action from audit_events where action like 'inventory.%'`)
    expect(actions.map((a) => a.action as string).sort()).toEqual(['inventory.batch_created', 'inventory.batch_status_changed', 'inventory.posted', 'inventory.reversed'])
    expect((await withTenant(api, ids.org_a!, (t) => verifyAuditChain(t, ids.org_a!))).ok).toBe(true)
  })
})
