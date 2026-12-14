/**
 * Stock counts in the database (migration 0026, Phase 2 Step 2.5 PR B, decided 14 Dec 2026; spec §7.4; AC-14):
 * a count sheet per location, one open at a time; each line keeps the ledger balance when it was counted and
 * whether the stock moved since the sheet was opened; a second person with an approver role at that premises
 * approves it, never anyone who took part, and only then are the variances posted (count_variance). Counts never
 * edit history. The app reads the count tables and changes them only through the functions tested here.
 * Needs a real Postgres: DATABASE_URL (migration owner), migrations applied.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { ensureApiLoginRole } from './roles.ts'
import { withTenant } from './index.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const owner = postgres(url, { max: 1, onnotice: () => {} })
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_counttest'
apiUrl.password = 'hola_api_counttest_pw'
let api: postgres.Sql
const ids: Record<string, string> = {}
const asA = <T>(work: (t: postgres.TransactionSql) => Promise<T>) => withTenant(api, ids.org!, work)
const err = (code: string) => expect.objectContaining({ code })

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = postgres(apiUrl.toString(), { max: 4, onnotice: () => {} })
  const [o] = await owner`insert into organizations (name) values ('Counts db') returning id`
  const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
  ids.org = o!.id
  for (const k of ['1', '2']) {
    const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'K' + randomUUID().slice(0, 6)}, ${'Branch ' + k}, 'Retail Pharmacy') returning id`
    const [store] = await owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${o!.id}, ${p!.id}, 'Store', 'Store') returning id`
    Object.assign(ids, { [`prem${k}`]: p!.id, [`store${k}`]: store!.id })
  }
  const [prod] = await owner`insert into master_products (organization_id, generic_name, base_unit, demo) values (${o!.id}, 'Demo metformin 500 mg', 'tablet', true) returning id`
  ids.product = prod!.id
  const people: Array<[string, string, string | null]> = [
    ['owner', 'Owner', null],
    ['io1', 'Inventory Officer', 'prem1'],
    ['io1b', 'Inventory Officer', 'prem1'],
    ['gm1', 'General Manager', 'prem1'],
    ['pic1', 'Superintendent / PIC', 'prem1'],
    ['gm2', 'General Manager', 'prem2'],
    ['cash1', 'Cashier', 'prem1'],
  ]
  for (const [k, role, prem] of people) {
    const [u] = await owner`insert into users (organization_id, full_name) values (${o!.id}, ${k}) returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${o!.id}, ${u!.id}, ${role}, ${prem ? ids[prem]! : null})`
    ids[k] = u!.id
  }
})

afterAll(async () => {
  await api?.end()
  await owner.end()
})

async function batch(): Promise<string> {
  const [b] = await asA((t) => t`insert into stock_batches (organization_id, product_id, batch_number, expiry, created_by)
    values (${ids.org!}, ${ids.product!}, ${'C-' + randomUUID().slice(0, 8)}, '2028-06-30', ${ids.gm1!}) returning id`)
  return b!.id as string
}
/** A fresh location at premises 1 holding `stock` (batch → quantity), so each test has its own sheet. */
async function location(stock: Record<string, number> = {}): Promise<string> {
  const [l] = await owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${ids.org!}, ${ids.prem1!}, ${'Shelf ' + randomUUID().slice(0, 4)}, 'Store') returning id`
  for (const [b, q] of Object.entries(stock)) await receive(b, q, l!.id)
  return l!.id as string
}
const receive = (b: string, q: number, loc: string) =>
  asA((t) => t`select * from post_stock(${randomUUID()}, 'purchase_receipt', 'GRN', ${ids.gm1!}, null, null, false, ${t.json([{ movement_type: 'purchase_receipt', location_id: loc, batch_id: b, quantity: q }])})`)
const sell = (b: string, q: number, loc: string) =>
  asA((t) => t`select * from post_stock(${randomUUID()}, 'sale', 'SALE', ${ids.gm1!}, null, null, false, ${t.json([{ movement_type: 'sale', location_id: loc, batch_id: b, quantity: -q }])})`)

const open = (loc: string, who = 'io1', key = randomUUID()) =>
  asA((t) => t`select * from open_stock_count(${key}, ${loc}, ${ids[who]!})`).then((r) => r[0]! as { count_id: string; replayed: boolean })
const count = (c: string, b: string, q: number, who = 'io1') => asA((t) => t`select * from record_count_line(${c}, ${b}, ${q}, ${ids[who]!})`)
const submit = (c: string, who = 'io1') => asA((t) => t`select * from submit_stock_count(${c}, ${ids[who]!})`)
const approve = (c: string, who = 'gm1', reason: string | null = 'Two packs missing after recount') =>
  asA((t) => t`select * from approve_stock_count(${c}, ${ids[who]!}, ${reason})`).then((r) => r[0]! as { posting_id: string | null; replayed: boolean })
const reject = (c: string, who = 'gm1', reason = 'Recount the top shelf') => asA((t) => t`select * from reject_stock_count(${c}, ${ids[who]!}, ${reason})`)
const lines = (c: string) =>
  owner`select batch_id, expected_qty, counted_qty, balance_at_count, moved_since_open, counted_by from stock_count_lines where count_id = ${c} order by batch_id`
const statusOf = async (c: string) => (await owner`select status from stock_counts where id = ${c}`)[0]!.status as string
const onHand = async (b: string, loc: string) => Number((await owner`select coalesce(sum(on_hand), 0) as n from stock_balances where batch_id = ${b} and location_id = ${loc}`)[0]!.n)

async function credential(userId: string, premisesId: string) {
  const doc = randomUUID()
  await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${doc}, ${ids.org!}, 'Credential evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${ids.org! + '/' + doc}, ${userId})`
  await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
    values (${ids.org!}, ${userId}, ${premisesId}, 'Pharmacist', ${'DEMO-' + randomUUID().slice(0, 8)}, 'Fictional council (demo)', 'Verified', '2030-12-31', ${doc}, ${ids.owner!})`
}

describe('AC-14: opening a count sheet', () => {
  it('lists every batch with stock at the location, with the balance then; one open count per location; a repeat is answered', async () => {
    const a = await batch()
    const b = await batch()
    const loc = await location({ [a]: 20, [b]: 5 })
    const key = randomUUID()
    const first = await open(loc, 'io1', key)
    expect(first.replayed).toBe(false)
    expect(await open(loc, 'io1', key)).toEqual({ count_id: first.count_id, replayed: true })
    expect((await lines(first.count_id)).map((l) => [l.batch_id, l.expected_qty, l.counted_qty]).sort()).toEqual(
      [
        [a, 20, null],
        [b, 5, null],
      ].sort(),
    )
    await expect(open(loc, 'gm1')).rejects.toEqual(err('HLC01'))
  })

  it('only a counter at that premises, or the Owner, counts: checked in the database too', async () => {
    const loc = await location()
    await expect(open(loc, 'cash1')).rejects.toEqual(err('HLP01'))
    await expect(open(loc, 'gm2')).rejects.toEqual(err('HLP01'))
    const { count_id } = await open(loc, 'owner')
    expect(count_id).toBeTruthy()
  })

  it('the app reads counts but never writes the tables itself', async () => {
    const loc = await location()
    const { count_id } = await open(loc)
    await expect(asA((t) => t`update stock_counts set status = 'Approved' where id = ${count_id}`)).rejects.toThrow(/permission denied/)
    await expect(asA((t) => t`insert into stock_count_lines (organization_id, count_id, batch_id, counted_qty) values (${ids.org!}, ${count_id}, ${randomUUID()}, 1)`)).rejects.toThrow(
      /permission denied/,
    )
    await expect(owner`delete from stock_counts where id = ${count_id}`).rejects.toThrow(/append-only|not deleted/)
  })
})

describe('AC-14: counting', () => {
  it('a line keeps the balance when it was counted and whether the stock moved since the sheet was opened', async () => {
    const a = await batch()
    const b = await batch()
    const loc = await location({ [a]: 20, [b]: 5 })
    const { count_id } = await open(loc)
    await sell(a, 2, loc) // a sale during the count
    await count(count_id, a, 17)
    await count(count_id, b, 5)
    const byBatch = Object.fromEntries((await lines(count_id)).map((l) => [l.batch_id as string, l]))
    expect(byBatch[a]).toMatchObject({ expected_qty: 20, counted_qty: 17, balance_at_count: 18, moved_since_open: true })
    expect(byBatch[b]).toMatchObject({ expected_qty: 5, counted_qty: 5, balance_at_count: 5, moved_since_open: false })
  })

  it('a batch found that the sheet did not list is added; a line can be counted again until the sheet is submitted', async () => {
    const a = await batch()
    const found = await batch()
    const loc = await location({ [a]: 3 })
    const { count_id } = await open(loc)
    await count(count_id, a, 4)
    await count(count_id, a, 3, 'io1b')
    await count(count_id, found, 2)
    const all = await lines(count_id)
    expect(all.find((l) => l.batch_id === a)).toMatchObject({ counted_qty: 3, counted_by: ids.io1b })
    expect(all.find((l) => l.batch_id === found)).toMatchObject({ expected_qty: null, counted_qty: 2, balance_at_count: 0 })
    await expect(count(count_id, a, -1)).rejects.toEqual(err('HLV01'))
  })

  it('submitted when every line is counted; after that no line changes', async () => {
    const a = await batch()
    const b = await batch()
    const loc = await location({ [a]: 3, [b]: 4 })
    const { count_id } = await open(loc)
    await count(count_id, a, 3)
    await expect(submit(count_id)).rejects.toEqual(err('HLV01'))
    await count(count_id, b, 4)
    await submit(count_id)
    await submit(count_id) // a repeat is answered
    expect(await statusOf(count_id)).toBe('Submitted')
    await expect(count(count_id, a, 2)).rejects.toEqual(err('HLC01'))
  })
})

describe('AC-14: approval by a second person, then the variances are posted', () => {
  async function submitted(who: string[] = ['io1']) {
    const a = await batch()
    const loc = await location({ [a]: 20 })
    const { count_id } = await open(loc, who[0])
    await sell(a, 2, loc)
    await count(count_id, a, 17, who[1] ?? who[0])
    await submit(count_id, who[0])
    return { a, loc, count_id }
  }

  it('an approver at that premises who took no part approves; the variance is counted minus the balance at count', async () => {
    const { a, loc, count_id } = await submitted()
    await sell(a, 1, loc) // a sale after the count, before approval
    const r = await approve(count_id, 'gm1')
    expect(r.replayed).toBe(false)
    const [p] = await owner`select document_type, document_id from stock_postings where id = ${r.posting_id}`
    expect(p).toMatchObject({ document_type: 'stock_count', document_id: count_id })
    const ms = await owner`select movement_type, quantity from inventory_movements where posting_id = ${r.posting_id}`
    expect(ms.map((m) => [m.movement_type, m.quantity])).toEqual([['count_variance', -1]])
    // 20, sold 2, counted 17 (one missing), sold 1: 16 on the shelf.
    expect(await onHand(a, loc)).toBe(16)
    expect(await statusOf(count_id)).toBe('Approved')
    expect(await approve(count_id, 'gm1')).toEqual({ posting_id: r.posting_id, replayed: true })
  })

  it('a recount never erases who counted first: they still took part and cannot approve (reviews M1/M3)', async () => {
    const a = await batch()
    const loc = await location({ [a]: 6 })
    const { count_id } = await open(loc, 'io1')
    await count(count_id, a, 5, 'gm1') // the GM counts the line...
    await count(count_id, a, 6, 'io1') // ...and the Inventory Officer counts it again
    await submit(count_id, 'io1')
    await expect(approve(count_id, 'gm1')).rejects.toEqual(err('HLP01'))
    const entries = await owner`select counted_by, counted_qty from stock_count_entries where count_id = ${count_id} order by counted_at`
    expect(entries.map((e) => [e.counted_by, e.counted_qty])).toEqual([
      [ids.gm1, 5],
      [ids.io1, 6],
    ])
    await expect(owner`update stock_count_entries set counted_qty = 1 where count_id = ${count_id}`).rejects.toThrow(/append-only/)
  })

  it('a variance needs a reason; at a quarantine location or on a blocked batch, the pharmacist in charge (compliance H2)', async () => {
    const { count_id } = await submitted()
    await expect(approve(count_id, 'gm1', null)).rejects.toEqual(err('HLV01'))
    const a = await batch()
    const [quar] = await owner`insert into stock_locations (organization_id, premises_id, name, kind, sellable) values (${ids.org!}, ${ids.prem1!}, ${'Q ' + randomUUID().slice(0, 4)}, 'Quarantine', false) returning id`
    await receive(a, 4, quar!.id)
    const q = await open(quar!.id)
    await count(q.count_id, a, 3)
    await submit(q.count_id)
    await expect(approve(q.count_id, 'gm1')).rejects.toEqual(err('HLA01'))
    await expect(approve(q.count_id, 'pic1')).rejects.toEqual(err('HLA01')) // the PIC role without a credential there
    await credential(ids.pic1!, ids.prem1!)
    await approve(q.count_id, 'pic1')
    // A blocked batch on a sellable shelf: the pharmacist in charge too.
    const blocked = await submitted()
    await owner`update stock_batches set status = 'Recalled' where id = ${blocked.a}`
    await expect(approve(blocked.count_id, 'gm1')).rejects.toEqual(err('HLA01'))
    await approve(blocked.count_id, 'pic1')
  })

  it('a sale made before a line was counted but synced after it means a recount, not a double deduction (security H3)', async () => {
    const a = await batch()
    const loc = await location({ [a]: 10 })
    const { count_id } = await open(loc)
    const soldAt = new Date(Date.now() - 1000).toISOString()
    await count(count_id, a, 8) // the shelf already shows the offline sale of 2
    await submit(count_id)
    // The offline sale reaches the server now, with the counter's earlier time.
    const [term] = await owner`insert into terminals (organization_id, premises_id, register_code, label, created_by) values (${ids.org!}, ${ids.prem1!}, ${'R' + randomUUID().slice(0, 4)}, 'Counter', ${ids.gm1!}) returning id`
    const event = randomUUID()
    await owner`insert into offline_sync_events (event_id, organization_id, terminal_id, sequence, schema_version, event_type, payload, status, outcome,
        premises_id, actor_user_id, occurred_at, synced_by_user_id)
      values (${event}, ${ids.org!}, ${term!.id}, 1, 1, 'sale.committed', '{}'::jsonb, 'pending', '{}'::jsonb, ${ids.prem1!}, ${ids.io1!}, ${soldAt}, ${ids.io1!})`
    await asA((t) => t`select * from post_stock(${event}, 'sale', 'SALE-OFFLINE', ${ids.io1!}, null, ${soldAt}, true, ${t.json([{ movement_type: 'sale', location_id: loc, batch_id: a, quantity: -2 }])})`)
    await expect(approve(count_id, 'gm1')).rejects.toEqual(err('HLC02'))
    expect(await onHand(a, loc)).toBe(8)
  })

  it('nobody approves a count they took part in, the Owner included; nor an Inventory Officer, nor an approver elsewhere', async () => {
    const { count_id } = await submitted(['owner', 'io1'])
    for (const who of ['owner', 'io1', 'io1b', 'gm2']) await expect(approve(count_id, who)).rejects.toEqual(err('HLP01'))
    await approve(count_id, 'pic1')
  })

  it('a count\'s variances are posted only by approving it, never by post_stock directly, and never reversed (security H2, compliance H1)', async () => {
    const { a, loc, count_id } = await submitted()
    const post = (lines: unknown[], doc = count_id) =>
      asA((t) => t`select * from post_stock(${randomUUID()}, 'stock_count', ${doc}, ${ids.gm1!}, 'Stock count', null, false, ${t.json(lines as postgres.JSONValue)})`)
    // Even exactly its variances (-1) are refused.
    await expect(post([{ movement_type: 'count_variance', location_id: loc, batch_id: a, quantity: -1 }])).rejects.toEqual(err('HLV01'))
    await expect(asA((t) => t`select * from post_stock_core(${randomUUID()}, 'stock_count', ${count_id}, ${ids.gm1!}, 'x', null, false, '[]'::jsonb)`)).rejects.toThrow(/permission denied/)
    const r = await approve(count_id, 'gm1')
    await expect(asA((t) => t`select * from reverse_stock_posting(${randomUUID()}, ${r.posting_id}, ${ids.pic1!}, 'Counted wrong')`)).rejects.toEqual(err('HLR01'))
    expect(await onHand(a, loc)).toBe(17)
  })

  it('a rejected count posts nothing and frees the location for a new sheet', async () => {
    const { a, loc, count_id } = await submitted()
    await expect(reject(count_id, 'io1')).rejects.toEqual(err('HLP01'))
    await expect(reject(count_id, 'gm1', 'x')).rejects.toEqual(err('HLV01'))
    await reject(count_id, 'gm1')
    expect(await statusOf(count_id)).toBe('Rejected')
    expect(await onHand(a, loc)).toBe(18)
    await expect(approve(count_id, 'gm1')).rejects.toEqual(err('HLC01'))
    await open(loc)
  })

  it('an approval that would take a balance below zero is refused; the count stays submitted for a recount', async () => {
    const a = await batch()
    const loc = await location({ [a]: 5 })
    const { count_id } = await open(loc)
    await count(count_id, a, 0) // variance -5
    await submit(count_id)
    await sell(a, 3, loc) // only 2 left: posting -5 would go below zero
    await expect(approve(count_id, 'gm1')).rejects.toEqual(err('HLN01'))
    expect(await statusOf(count_id)).toBe('Submitted')
  })

  it('a decided count never changes, not even through the functions', async () => {
    const { count_id } = await submitted()
    await approve(count_id, 'gm1')
    await expect(reject(count_id, 'pic1')).rejects.toEqual(err('HLC01'))
    await expect(asA((t) => t`select * from cancel_stock_count(${count_id}, ${ids.io1!}, 'Wrong shelf')`)).rejects.toEqual(err('HLC01'))
    await expect(owner`update stock_counts set status = 'Open' where id = ${count_id}`).rejects.toThrow(/decided/)
  })

  it('an open sheet is cancelled by whoever opened it or an approver there, with a reason', async () => {
    const loc = await location()
    const { count_id } = await open(loc, 'io1')
    await expect(asA((t) => t`select * from cancel_stock_count(${count_id}, ${ids.io1b!}, 'Wrong shelf')`)).rejects.toEqual(err('HLP01'))
    await asA((t) => t`select * from cancel_stock_count(${count_id}, ${ids.io1!}, 'Wrong shelf')`)
    expect(await statusOf(count_id)).toBe('Cancelled')
  })
})

/** Waits until some session is blocked by the session `pid`. */
async function blockedBy(pid: number) {
  for (let i = 0; i < 150; i++) {
    const [w] = await owner`select count(*)::int as n from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))`
    if (w!.n > 0) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('the other session never waited on the lock')
}

/** Runs `work` in a tenant transaction and holds it open until released; resolves `started` with its pid once the work is done. */
function held(work: (t: postgres.TransactionSql) => Promise<unknown>) {
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => (release = r))
  let started: (pid: number) => void = () => {}
  const pid = new Promise<number>((r) => (started = r))
  const done = asA(async (t) => {
    await work(t)
    const [me] = await t`select pg_backend_pid() as pid`
    started(me!.pid as number)
    await gate
  })
  return { pid, release, done }
}

describe('AC-14: counts under concurrency (security re-review of PR B)', () => {
  it('a late-synced sale still in flight when approval starts is waited for, then means a recount (M-A)', async () => {
    const a = await batch()
    const loc = await location({ [a]: 10 })
    const { count_id } = await open(loc)
    const soldAt = new Date(Date.now() - 1000).toISOString()
    await count(count_id, a, 8)
    await submit(count_id)
    const [term] = await owner`insert into terminals (organization_id, premises_id, register_code, label, created_by) values (${ids.org!}, ${ids.prem1!}, ${'R' + randomUUID().slice(0, 4)}, 'Counter', ${ids.gm1!}) returning id`
    const event = randomUUID()
    await owner`insert into offline_sync_events (event_id, organization_id, terminal_id, sequence, schema_version, event_type, payload, status, outcome,
        premises_id, actor_user_id, occurred_at, synced_by_user_id)
      values (${event}, ${ids.org!}, ${term!.id}, 1, 1, 'sale.committed', '{}'::jsonb, 'pending', '{}'::jsonb, ${ids.prem1!}, ${ids.io1!}, ${soldAt}, ${ids.io1!})`
    // The sync has posted the sale but not committed when the approval starts.
    const sync = held((t) => t`select * from post_stock(${event}, 'sale', 'SALE-OFFLINE', ${ids.io1!}, null, ${soldAt}, true, ${t.json([{ movement_type: 'sale', location_id: loc, batch_id: a, quantity: -2 }])})`)
    const holder = await sync.pid
    const approval = approve(count_id, 'gm1')
    await blockedBy(holder)
    sync.release()
    await sync.done
    await expect(approval).rejects.toEqual(err('HLC02'))
    expect(await onHand(a, loc)).toBe(8)
    expect(await statusOf(count_id)).toBe('Submitted')
  })

  it('a line counted while a sale is in flight waits for it, so its balance has the sale (M-B)', async () => {
    const a = await batch()
    const loc = await location({ [a]: 10 })
    const { count_id } = await open(loc)
    const sale = held((t) => t`select * from post_stock(${randomUUID()}, 'sale', 'SALE', ${ids.gm1!}, null, null, false, ${t.json([{ movement_type: 'sale', location_id: loc, batch_id: a, quantity: -2 }])})`)
    const holder = await sale.pid
    const counting = count(count_id, a, 8) // the shelf already shows the sale
    await blockedBy(holder)
    sale.release()
    await sale.done
    await counting
    expect((await lines(count_id))[0]).toMatchObject({ balance_at_count: 8, counted_qty: 8, moved_since_open: true })
    await submit(count_id)
    expect((await approve(count_id, 'gm1', null)).posting_id).toBeNull() // no variance: nothing posted, no reason needed
    expect(await onHand(a, loc)).toBe(8)
    expect(await submit(count_id)).toEqual([{ replayed: true }]) // a repeat of the submit, after the decision, is answered
  })

  it('two people open a count for the same location at the same time: exactly one succeeds', async () => {
    const a = await batch()
    const loc = await location({ [a]: 3 })
    // io1's open is written but not committed when io1b's starts; io1b's then waits on the one-open-per-location index.
    const first = held((t) => t`select * from open_stock_count(${randomUUID()}, ${loc}, ${ids.io1!})`)
    const holder = await first.pid
    const second = open(loc, 'io1b')
    await blockedBy(holder)
    first.release()
    await first.done
    await expect(second).rejects.toEqual(err('HLC01'))
    const sheets = await owner`select opened_by, status from stock_counts where location_id = ${loc}`
    expect(sheets.map((r) => [r.opened_by, r.status])).toEqual([[ids.io1, 'Open']])
  })

  it('a quarantine held open while approval starts is waited for: then only the pharmacist in charge approves (L-B)', async () => {
    const a = await batch()
    const loc = await location({ [a]: 6 })
    const { count_id } = await open(loc)
    await count(count_id, a, 5) // a variance of -1
    await submit(count_id)
    const hold = held((t) => t`select * from change_batch_status(${randomUUID()}, ${a}, 'Available', 'Quarantined', ${ids.gm1!}, 'Supplier query', null)`)
    const holder = await hold.pid
    const approval = approve(count_id, 'gm1')
    await blockedBy(holder)
    hold.release()
    await hold.done
    await expect(approval).rejects.toEqual(err('HLA01'))
    expect(await statusOf(count_id)).toBe('Submitted')
  })

  it('a line counted while the first posting of that batch there is in flight waits for it (no balance row yet)', async () => {
    const loc = await location()
    const { count_id } = await open(loc)
    const b = await batch() // nothing of it at this location yet
    const receipt = held((t) => t`select * from post_stock(${randomUUID()}, 'purchase_receipt', 'GRN', ${ids.gm1!}, null, null, false, ${t.json([{ movement_type: 'purchase_receipt', location_id: loc, batch_id: b, quantity: 4 }])})`)
    const holder = await receipt.pid
    const counting = count(count_id, b, 4) // found on the shelf
    await blockedBy(holder)
    receipt.release()
    await receipt.done
    await counting
    expect((await lines(count_id))[0]).toMatchObject({ batch_id: b, counted_qty: 4, balance_at_count: 4 })
  })

  it('the stock_count: key prefix is the approval\'s: no posting or reversal can take it (L-A)', async () => {
    const a = await batch()
    const loc = await location()
    const key = 'stock_count:' + randomUUID()
    await expect(asA((t) => t`select * from post_stock(${key}, 'purchase_receipt', 'GRN', ${ids.gm1!}, null, null, false, ${t.json([{ movement_type: 'purchase_receipt', location_id: loc, batch_id: a, quantity: 1 }])})`))
      .rejects.toEqual(err('HLV01'))
    const [r] = await receive(a, 1, loc)
    await expect(asA((t) => t`select * from reverse_stock_posting(${key}, ${r!.posting_id}, ${ids.gm1!}, 'Wrong receipt')`)).rejects.toEqual(err('HLV01'))
  })
})
