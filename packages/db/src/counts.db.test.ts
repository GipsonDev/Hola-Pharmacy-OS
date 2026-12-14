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
const approve = (c: string, who = 'gm1') => asA((t) => t`select * from approve_stock_count(${c}, ${ids[who]!})`).then((r) => r[0]! as { posting_id: string | null; replayed: boolean })
const reject = (c: string, who = 'gm1', reason = 'Recount the top shelf') => asA((t) => t`select * from reject_stock_count(${c}, ${ids[who]!}, ${reason})`)
const lines = (c: string) =>
  owner`select batch_id, expected_qty, counted_qty, balance_at_count, moved_since_open, counted_by from stock_count_lines where count_id = ${c} order by batch_id`
const statusOf = async (c: string) => (await owner`select status from stock_counts where id = ${c}`)[0]!.status as string
const onHand = async (b: string, loc: string) => Number((await owner`select coalesce(sum(on_hand), 0) as n from stock_balances where batch_id = ${b} and location_id = ${loc}`)[0]!.n)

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

  it('nobody approves a count they took part in, the Owner included; nor an Inventory Officer, nor an approver elsewhere', async () => {
    const { count_id } = await submitted(['owner', 'io1'])
    for (const who of ['owner', 'io1', 'io1b', 'gm2']) await expect(approve(count_id, who)).rejects.toEqual(err('HLP01'))
    await approve(count_id, 'pic1')
  })

  it('post_stock accepts a count posting only for a submitted count, with exactly its variances', async () => {
    const { a, loc, count_id } = await submitted()
    const post = (lines: unknown[], doc = count_id) =>
      asA((t) => t`select * from post_stock(${randomUUID()}, 'stock_count', ${doc}, ${ids.gm1!}, 'Stock count', null, false, ${t.json(lines as postgres.JSONValue)})`)
    await expect(post([{ movement_type: 'count_variance', location_id: loc, batch_id: a, quantity: 50 }])).rejects.toEqual(err('HLV01'))
    await expect(post([{ movement_type: 'count_variance', location_id: loc, batch_id: a, quantity: -1 }], randomUUID())).rejects.toEqual(err('HLV01'))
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
