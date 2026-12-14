/**
 * Stock count routes against a real Postgres, as the API's non-superuser role (Phase 2 Step 2.5 PR B, decided
 * 14 Dec 2026; spec §7.4; AC-14): a count sheet per location, counted blind (enforced in the API: while a person's
 * count at a location is undecided, the inventory read hides that location's quantities from them too); each
 * line's variance is counted minus the balance when it was counted, with lines that moved since the sheet opened
 * flagged; a second person with an approver role at that premises approves, never anyone who took part.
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
apiUrl.username = 'hola_api_countroutes'
apiUrl.password = 'hola_api_countroutes_pw'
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
  const [o] = await owner`insert into organizations (name, login_code) values ('Counts', ${'c' + run}) returning id`
  const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
  ids.org = o!.id
  for (const k of ['one', 'two']) {
    const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'N' + k.slice(0, 1).toUpperCase() + run}, ${k}, 'Retail Pharmacy') returning id`
    ids[k] = p!.id
  }
  const [prod] = await owner`insert into master_products (organization_id, generic_name, base_unit, demo) values (${o!.id}, 'Demo omeprazole 20 mg', 'capsule', true) returning id`
  ids.product = prod!.id
  const people: Array<[string, string, string | null]> = [
    ['owner', 'Owner', null],
    ['io', 'Inventory Officer', 'one'],
    ['io2', 'Inventory Officer', 'one'],
    ['gm', 'General Manager', 'one'],
    ['pic', 'Superintendent / PIC', 'one'],
    ['gm_two', 'General Manager', 'two'],
    ['cash', 'Cashier', 'one'],
  ]
  const identity = app.identity!
  for (const [k, role, prem] of people) {
    const [u] = await owner`insert into users (organization_id, full_name) values (${o!.id}, ${k}) returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${o!.id}, ${u!.id}, ${role}, ${prem ? ids[prem]! : null})`
    ids[`user_${k}`] = u!.id
    const r = await createStaffLogin(
      { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false },
      { organizationId: o!.id, userId: u!.id, staffNumber: 'cnt-' + k.replace(/_/g, '-'), name: k, password: PW },
    )
    jars[k] = await session(r.login, ['Owner', 'General Manager', 'Superintendent / PIC'].includes(role))
  }
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

const I = '/v1/inventory'
type Err = { error: { code: string } }
type Line = { batchId: string; countedQty: number | null; expectedQty?: number | null; balanceAtCount?: number | null; variance?: number | null; movedSinceOpen?: boolean | null }
type Count = { id: string; status: string; lines: Line[]; blind: boolean }
const code = (r: { json: () => unknown }) => (r.json() as Err).error.code

/** A batch with `stock` units at a fresh store location of premises one. */
async function stocked(stock: number[]): Promise<{ location: string; batches: string[] }> {
  const [l] = await owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${ids.org!}, ${ids.one!}, ${'Shelf ' + randomUUID().slice(0, 4)}, 'Store') returning id`
  const batches: string[] = []
  for (const q of stock) {
    const res = await call('POST', `${I}/batches`, { jar: jars.io!, body: { productId: ids.product, batchNumber: 'K-' + randomUUID().slice(0, 8), expiry: '2028-06-30' } })
    const b = (res.json() as { batch: { id: string } }).batch.id
    batches.push(b)
    // A receipt, posted straight through post_stock: opening stock is refused once the premises has sold (other tests sell here).
    await withTenant(owner, ids.org!, (t) => t`select * from post_stock(${randomUUID()}, 'purchase_receipt', 'GRN', ${ids.user_gm!}, null, null, false,
      ${JSON.stringify([{ movement_type: 'purchase_receipt', location_id: l!.id, batch_id: b, quantity: q }])}::jsonb)`)
  }
  return { location: l!.id as string, batches }
}
const open = (who: string, locationId: string, key = randomUUID()) => call('POST', `${I}/counts`, { jar: jars[who]!, body: { idempotencyKey: key, locationId } })
const get = (who: string, id: string) => call('GET', `${I}/counts/${id}`, { jar: jars[who]! })
const count = (who: string, id: string, batchId: string, countedQty: number) => call('POST', `${I}/counts/${id}/lines`, { jar: jars[who]!, body: { batchId, countedQty } })
const act = (who: string, id: string, action: string, body: object = {}) => call('POST', `${I}/counts/${id}/${action}`, { jar: jars[who]!, body })
const sell = (b: string, q: number, loc: string) =>
  withTenant(owner, ids.org!, (t) => t`select * from post_stock(${randomUUID()}, 'sale', 'SALE', ${ids.user_gm!}, null, null, false, ${JSON.stringify([{ movement_type: 'sale', location_id: loc, batch_id: b, quantity: -q }])}::jsonb)`)

describe('AC-14: a blind count, enforced in the API', () => {
  it('the counter sees the sheet without expected quantities, and the inventory read hides that location from them', async () => {
    const { location, batches } = await stocked([20, 5])
    const opened = await open('io', location)
    expect(opened.statusCode).toBe(201)
    const sheet = opened.json() as Count
    expect(sheet.blind).toBe(true)
    expect(sheet.lines.map((l) => l.batchId).sort()).toEqual([...batches].sort())
    for (const l of sheet.lines) expect(l).not.toHaveProperty('expectedQty')
    const inventory = (await call('GET', `${I}/premises/${ids.one!}`, { jar: jars.io! })).json() as { rows: Array<{ location: { id: string }; onHand: number | null; hiddenForCount: boolean }> }
    const here = inventory.rows.filter((r) => r.location.id === location)
    expect(here.length).toBeGreaterThan(0)
    expect(here.every((r) => r.hiddenForCount && r.onHand === null)).toBe(true)
    // The batch page's holdings too: the location is listed, locked, with no quantity (Step 2.5 PR C1).
    const detail = (await call('GET', `${I}/batches/${batches[0]!}`, { jar: jars.io! })).json() as { holdings: Array<{ locationId: string; onHand: number | null; hiddenForCount: boolean }> }
    expect(detail.holdings.filter((h) => h.locationId === location)).toEqual([expect.objectContaining({ onHand: null, hiddenForCount: true })])
    const gmDetail = (await call('GET', `${I}/batches/${batches[0]!}`, { jar: jars.gm! })).json() as { holdings: Array<{ locationId: string; onHand: number | null; hiddenForCount: boolean }> }
    expect(gmDetail.holdings.filter((h) => h.locationId === location)).toEqual([expect.objectContaining({ onHand: null, hiddenForCount: true })])
    // Another counter at that premises is hidden too, before entering a figure (security M3); so is an approver
    // who could still count there while the sheet is open (re-review M-D) ...
    const io2View = (await call('GET', `${I}/premises/${ids.one!}`, { jar: jars.io2! })).json() as { rows: Array<{ location: { id: string }; hiddenForCount: boolean }> }
    expect(io2View.rows.filter((r) => r.location.id === location).every((r) => r.hiddenForCount)).toBe(true)
    type View = { rows: Array<{ location: { id: string }; onHand: number | null; hiddenForCount: boolean }> }
    const gmOpen = (await call('GET', `${I}/premises/${ids.one!}`, { jar: jars.gm! })).json() as View
    expect(gmOpen.rows.filter((r) => r.location.id === location).every((r) => r.hiddenForCount && r.onHand === null)).toBe(true)
    // ... and sees the quantities once it is submitted, having taken no part.
    for (const b of batches) await count('io', sheet.id, b, 1)
    expect((await act('io', sheet.id, 'submit')).statusCode).toBe(200)
    const gmSubmitted = (await call('GET', `${I}/premises/${ids.one!}`, { jar: jars.gm! })).json() as View
    expect(gmSubmitted.rows.filter((r) => r.location.id === location).map((r) => r.onHand).sort()).toEqual([20, 5].sort())
    const ioSubmitted = (await call('GET', `${I}/premises/${ids.one!}`, { jar: jars.io! })).json() as View
    expect(ioSubmitted.rows.filter((r) => r.location.id === location).every((r) => r.hiddenForCount)).toBe(true)
    await act('gm', sheet.id, 'reject', { reason: 'Test sheet only' })
  })

  it('a counted location below zero is still listed, locked, on the batch page, as on the inventory read (PR C1 check, L1)', async () => {
    const { location, batches } = await stocked([2])
    const sheet = (await open('io', location)).json() as Count
    // An offline sale of 3 synced while the sheet is open: the balance goes to -1.
    const soldAt = new Date(Date.now() - 1000).toISOString()
    const [term] = await owner`insert into terminals (organization_id, premises_id, register_code, label, created_by) values (${ids.org!}, ${ids.one!}, ${'R' + randomUUID().slice(0, 4)}, 'Counter', ${ids.user_gm!}) returning id`
    const event = randomUUID()
    await owner`insert into offline_sync_events (event_id, organization_id, terminal_id, sequence, schema_version, event_type, payload, status, outcome,
        premises_id, actor_user_id, occurred_at, synced_by_user_id)
      values (${event}, ${ids.org!}, ${term!.id}, 1, 1, 'sale.committed', '{}'::jsonb, 'pending', '{}'::jsonb, ${ids.one!}, ${ids.user_io!}, ${soldAt}, ${ids.user_io!})`
    await withTenant(owner, ids.org!, (t) => t`select * from post_stock(${event}, 'sale', 'SALE-OFFLINE', ${ids.user_io!}, null, ${soldAt}, true,
      ${JSON.stringify([{ movement_type: 'sale', location_id: location, batch_id: batches[0]!, quantity: -3 }])}::jsonb)`)
    type Holdings = { holdings: Array<{ locationId: string; onHand: number | null; hiddenForCount: boolean }> }
    const counter = (await call('GET', `${I}/batches/${batches[0]!}`, { jar: jars.io! })).json() as Holdings
    expect(counter.holdings.filter((h) => h.locationId === location)).toEqual([expect.objectContaining({ onHand: null, hiddenForCount: true })])
    const stock = (await call('GET', `${I}/premises/${ids.one!}`, { jar: jars.io! })).json() as { rows: Array<{ location: { id: string }; batch: { id: string }; hiddenForCount: boolean }> }
    expect(stock.rows.filter((r) => r.location.id === location && r.batch.id === batches[0]).map((r) => r.hiddenForCount)).toEqual([true])
    await act('io', sheet.id, 'cancel', { reason: 'Test sheet only' })
    // Not counting any more: a balance below zero is not a holding on the batch page.
    const after = (await call('GET', `${I}/batches/${batches[0]!}`, { jar: jars.io! })).json() as Holdings
    expect(after.holdings.filter((h) => h.locationId === location)).toEqual([])
  })

  it('a cancelled sheet stays blind to everyone; a rejected one to whoever took part (reviews of PR B)', async () => {
    const { location, batches } = await stocked([9])
    const sheet = (await open('io', location)).json() as Count
    await act('io', sheet.id, 'cancel', { reason: 'Wrong shelf' })
    const cancelled = (await get('io', sheet.id)).json() as Count
    expect(cancelled.blind).toBe(true)
    for (const l of cancelled.lines) expect(l).not.toHaveProperty('expectedQty')
    expect(((await get('gm', sheet.id)).json() as Count).blind).toBe(true)
    const again = (await open('io', location)).json() as Count
    await count('io', again.id, batches[0]!, 9)
    await act('io', again.id, 'submit')
    await act('gm', again.id, 'reject', { reason: 'Recount the top shelf' })
    expect(((await get('io', again.id)).json() as Count).blind).toBe(true)
    expect(((await get('pic', again.id)).json() as Count).blind).toBe(false)
  })

  it('one sheet per location at a time; a Cashier does not count; a repeat of the same open is answered', async () => {
    const { location } = await stocked([3])
    const key = randomUUID()
    const first = await open('io', location, key)
    expect((await open('io', location, key)).statusCode).toBe(200)
    expect(((await open('io', location, key)).json() as Count).id).toBe((first.json() as Count).id)
    expect(code(await open('io2', location))).toBe('count_already_open')
    expect((await open('cash', (await stocked([1])).location)).statusCode).toBe(403)
  })
})

describe('AC-14: counting, approval by a second person, variances posted', () => {
  it('the approver sees expected, balance at count, variance and the moved flag; approval posts the variances', async () => {
    const { location, batches } = await stocked([20, 5])
    const [a, b] = batches as [string, string]
    const sheet = (await open('io', location)).json() as Count
    await sell(a, 2, location)
    expect((await count('io', sheet.id, a, 17)).statusCode).toBe(200)
    expect((await count('io2', sheet.id, b, 5)).statusCode).toBe(200)
    expect(code(await count('io', sheet.id, a, -1))).toBe('quantity_invalid')
    expect((await act('io', sheet.id, 'submit')).statusCode).toBe(200)
    // The counter's view stays blind until the count is decided.
    expect(((await get('io', sheet.id)).json() as Count).blind).toBe(true)
    const review = (await get('gm', sheet.id)).json() as Count
    expect(review.blind).toBe(false)
    const lineA = review.lines.find((l) => l.batchId === a)!
    expect(lineA).toMatchObject({ expectedQty: 20, countedQty: 17, balanceAtCount: 18, variance: -1, movedSinceOpen: true })
    // Nobody who took part approves; nor an approver elsewhere.
    expect((await act('io', sheet.id, 'approve')).statusCode).toBe(403)
    expect((await act('gm_two', sheet.id, 'approve')).statusCode).toBe(403)
    // A variance needs a reason (spec §7.1).
    expect(code(await act('gm', sheet.id, 'approve'))).toBe('reason_required')
    const approved = await act('gm', sheet.id, 'approve', { reason: 'One pack missing, checked twice' })
    expect(approved.statusCode).toBe(200)
    expect(approved.json()).toMatchObject({ status: 'Approved', decisionReason: 'One pack missing, checked twice' })
    expect((await act('gm', sheet.id, 'approve', { reason: 'One pack missing, checked twice' })).statusCode).toBe(200) // a repeat is answered
    // A count is never reversed: a wrong one is corrected by a new count.
    const posting = (approved.json() as { postingId: string }).postingId
    const rev = await call('POST', `${I}/postings/${posting}/reverse`, { jar: jars.pic!, body: { idempotencyKey: randomUUID(), reason: 'Counted wrong' } })
    expect(code(rev)).toBe('reversal_not_allowed')
    const [bal] = await owner`select on_hand from stock_balances where batch_id = ${a} and location_id = ${location}`
    expect(bal!.on_hand).toBe(17)
    // Decided: the inventory is visible to the counter again.
    const inv = (await call('GET', `${I}/premises/${ids.one!}`, { jar: jars.io! })).json() as { rows: Array<{ location: { id: string }; hiddenForCount: boolean }> }
    expect(inv.rows.filter((r) => r.location.id === location).every((r) => !r.hiddenForCount)).toBe(true)
  })

  it('a sheet is submitted only when every line is counted; a rejected one posts nothing; an open one can be cancelled', async () => {
    const { location, batches } = await stocked([4, 6])
    const sheet = (await open('io', location)).json() as Count
    await count('io', sheet.id, batches[0]!, 3)
    expect(code(await act('io', sheet.id, 'submit'))).toBe('count_incomplete')
    await count('io', sheet.id, batches[1]!, 6)
    await act('io', sheet.id, 'submit')
    expect(code(await count('io', sheet.id, batches[0]!, 4))).toBe('count_not_open')
    expect(code(await act('pic', sheet.id, 'reject', { reason: 'x' }))).toBe('invalid_body')
    expect((await act('pic', sheet.id, 'reject', { reason: 'Recount the top shelf' })).json()).toMatchObject({ status: 'Rejected' })
    const [bal] = await owner`select on_hand from stock_balances where batch_id = ${batches[0]!} and location_id = ${location}`
    expect(bal!.on_hand).toBe(4)
    const again = (await open('io', location)).json() as Count
    expect((await act('io2', again.id, 'cancel', { reason: 'Wrong shelf' })).statusCode).toBe(403)
    expect((await act('io', again.id, 'cancel', { reason: 'Wrong shelf' })).json()).toMatchObject({ status: 'Cancelled' })
  })

  it('an approval that would take a balance below zero is refused: recount', async () => {
    const { location, batches } = await stocked([5])
    const sheet = (await open('io', location)).json() as Count
    await count('io', sheet.id, batches[0]!, 0)
    await act('io', sheet.id, 'submit')
    await sell(batches[0]!, 3, location)
    expect(code(await act('gm', sheet.id, 'approve', { reason: 'Five missing' }))).toBe('insufficient_stock')
  })

  it('counts are listed per premises for staff who may view it', async () => {
    const list = await call('GET', `${I}/premises/${ids.one!}/counts`, { jar: jars.gm! })
    expect(list.statusCode).toBe(200)
    expect((list.json() as { counts: unknown[] }).counts.length).toBeGreaterThan(0)
    expect((await call('GET', `${I}/premises/${ids.one!}/counts`, { jar: jars.gm_two! })).statusCode).toBe(403)
  })
})

describe('audit (AC-27)', () => {
  it('the approver is warned about each terminal at that premises not synced since the sheet was opened (a warning, not a block)', async () => {
    // Registered, then enrolled (a terminal is active only by enrolment, with a key).
    const terminal = async (label: string) => {
      const [k] = await owner`insert into terminals (organization_id, premises_id, register_code, label, created_by)
        values (${ids.org!}, ${ids.one!}, ${'T' + randomUUID().slice(0, 6)}, ${label}, ${ids.user_gm!}) returning id`
      await owner`update terminals set status = 'active', public_key = '{"kty":"EC"}'::jsonb, enrolled_at = now() where id = ${k!.id}`
      return k!.id as string
    }
    const event = (terminalId: string, receivedAt: string | null) =>
      owner`insert into offline_sync_events (event_id, organization_id, terminal_id, sequence, schema_version, event_type, payload, status, outcome,
          premises_id, actor_user_id, occurred_at, synced_by_user_id, received_at)
        values (${randomUUID()}, ${ids.org!}, ${terminalId}, ${Math.floor(Math.random() * 1e9)}, 1, 'sale.committed', '{}'::jsonb, 'accepted', '{}'::jsonb,
          ${ids.one!}, ${ids.user_io!}, now() - interval '2 hours', ${ids.user_io!}, coalesce(${receivedAt}::timestamptz, now()))`
    const synced = await terminal('Front counter')
    const stale = await terminal('Back counter')
    const never = await terminal('New tablet')
    await event(synced, new Date(Date.now() - 3_600_000).toISOString())
    await event(stale, new Date(Date.now() - 3_600_000).toISOString())
    const { location, batches } = await stocked([4])
    const sheet = (await open('io', location)).json() as Count
    await event(synced, null) // synced again after the sheet was opened
    await count('io', sheet.id, batches[0]!, 3)
    await act('io', sheet.id, 'submit')
    type Terminal = { terminalId: string; label: string; lastSyncedAt: string | null; notSyncedSinceOpen: boolean }
    const mine = (v: { terminals: Terminal[] }) => new Map(v.terminals.filter((k) => [synced, stale, never].includes(k.terminalId)).map((k) => [k.terminalId, k]))
    const seen = mine((await get('gm', sheet.id)).json() as { terminals: Terminal[] })
    expect(seen.get(synced)).toMatchObject({ label: 'Front counter', notSyncedSinceOpen: false })
    expect(seen.get(stale)).toMatchObject({ notSyncedSinceOpen: true })
    expect(seen.get(stale)!.lastSyncedAt).not.toBeNull()
    expect(seen.get(never)).toMatchObject({ lastSyncedAt: null, notSyncedSinceOpen: true })
    // Not a block: it is approved, and the answer keeps the warning as it was at approval.
    const approved = await act('gm', sheet.id, 'approve', { reason: 'One pack missing, checked twice' })
    expect(approved.statusCode).toBe(200)
    const answer = approved.json() as Count & { terminals: Terminal[] }
    expect(answer.status).toBe('Approved')
    expect(mine(answer).get(stale)).toMatchObject({ notSyncedSinceOpen: true })
    // A decided count no longer lists them (the warning was for the decision).
    expect(((await get('gm', sheet.id)).json() as { terminals: Terminal[] }).terminals).toEqual([])
    await owner`update terminals set status = 'revoked', revoked_at = now(), revoked_by = ${ids.user_gm!}, revoked_reason = 'test done' where id in (${synced}, ${stale}, ${never})`
  })

  it('counts opened, submitted, approved, rejected and cancelled are in the chain, which still verifies', async () => {
    const actions = await withTenant(api, ids.org!, (t) => t`select distinct action from audit_events where action like 'inventory.count_%'`)
    expect(actions.map((a) => a.action as string).sort()).toEqual(
      ['inventory.count_approved', 'inventory.count_cancelled', 'inventory.count_opened', 'inventory.count_rejected', 'inventory.count_submitted'].sort(),
    )
    expect((await withTenant(api, ids.org!, (t) => verifyAuditChain(t, ids.org!))).ok).toBe(true)
  })
})
