/**
 * The posting functions (migration 0023, Phase 2 Step 2.4): post_stock and reverse_stock_posting are the only way
 * to write inventory_movements. These hold even if the API skipped a check: tenancy from the session, one posting
 * per idempotency key (AC-18), whole-posting reversals as the only correction (AC-14), no negative stock online
 * (spec §7.4), and balances that always equal the ledger. Needs a real Postgres: DATABASE_URL (migration owner),
 * migrations applied.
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
apiUrl.username = 'hola_api_postingtest'
apiUrl.password = 'hola_api_postingtest_pw'
let api: postgres.Sql
const ids: Record<string, string> = {}

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = postgres(apiUrl.toString(), { max: 6, onnotice: () => {} })
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Posting db ' + org}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'P' + randomUUID().slice(0, 6)}, 'Branch', 'Retail Pharmacy') returning id`
    const [store] = await owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${o!.id}, ${p!.id}, 'Main store', 'Store') returning id`
    const [quar] = await owner`insert into stock_locations (organization_id, premises_id, name, kind, sellable) values (${o!.id}, ${p!.id}, 'Quarantine', 'Quarantine', false) returning id`
    const [u] = await owner`insert into users (organization_id, full_name) values (${o!.id}, 'Storekeeper') returning id`
    const [s] = await owner`insert into users (organization_id, full_name, status) values (${o!.id}, 'Suspended storekeeper', 'Suspended') returning id`
    const [prod] = await owner`insert into master_products (organization_id, generic_name, base_unit) values (${o!.id}, 'Demo paracetamol 500 mg', 'tablet') returning id`
    // A second premises, to show quarantine and release never cross sites.
    const [p2] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'Q' + randomUUID().slice(0, 6)}, 'Second branch', 'Retail Pharmacy') returning id`
    const [quar2] = await owner`insert into stock_locations (organization_id, premises_id, name, kind, sellable) values (${o!.id}, ${p2!.id}, 'Quarantine', 'Quarantine', false) returning id`
    const [term] = await owner`insert into terminals (organization_id, premises_id, register_code, label, created_by)
      values (${o!.id}, ${p!.id}, 'R1', 'Counter 1', ${u!.id}) returning id`
    Object.assign(ids, {
      [`org_${org}`]: o!.id,
      [`prem_${org}`]: p!.id,
      [`prem2_${org}`]: p2!.id,
      [`store_${org}`]: store!.id,
      [`quar_${org}`]: quar!.id,
      [`quar2_${org}`]: quar2!.id,
      [`terminal_${org}`]: term!.id,
      [`user_${org}`]: u!.id,
      [`suspended_${org}`]: s!.id,
      [`product_${org}`]: prod!.id,
    })
  }
})

let sequence = 1
/** A sale event as sync replay records it (offline_sync_events): the only kind of posting that names its own time. */
async function saleEvent(occurredAt: string, actor = ids.user_a!, premises = ids.prem_a!): Promise<string> {
  const id = randomUUID()
  await owner`insert into offline_sync_events (event_id, organization_id, terminal_id, sequence, schema_version, event_type, payload, status, outcome,
      premises_id, actor_user_id, occurred_at, synced_by_user_id)
    values (${id}, ${ids.org_a!}, ${ids.terminal_a!}, ${sequence++}, 1, 'sale.committed', '{}'::jsonb, 'pending', '{}'::jsonb,
      ${premises}, ${actor}, ${occurredAt}, ${ids.user_a!})`
  return id
}

afterAll(async () => {
  await api?.end()
  await owner.end()
})

/** A fresh batch (no cost: cost comes with goods receipts in Phase 3). */
async function batch(org = 'a'): Promise<string> {
  const [b] = await owner`insert into stock_batches (organization_id, product_id, batch_number, expiry)
    values (${ids[`org_${org}`]!}, ${ids[`product_${org}`]!}, ${'B-' + randomUUID().slice(0, 8)}, '2028-06-30') returning id`
  return b!.id as string
}

type Line = { movement_type: string; location_id: string; batch_id: string; quantity: number }
type Opts = { key?: string; type?: string; doc?: string; actor?: string; reason?: string | null; occurredAt?: string | null; allowNegative?: boolean; org?: string; sleep?: number }
type Result = { posting_id: string; replayed: boolean }

const line = (batchId: string, quantity: number, movementType = quantity > 0 ? 'purchase_receipt' : 'sale', locationId = ids.store_a!): Line => ({
  movement_type: movementType,
  location_id: locationId,
  batch_id: batchId,
  quantity,
})

function post(lines: unknown[], o: Opts = {}): Promise<Result> {
  return withTenant(api, ids[`org_${o.org ?? 'a'}`]!, async (t) => {
    const [r] = await t`select * from post_stock(${o.key ?? randomUUID()}, ${o.type ?? 'purchase_receipt'}, ${o.doc ?? 'doc-' + randomUUID().slice(0, 8)},
      ${o.actor ?? ids[`user_${o.org ?? 'a'}`]!}, ${o.reason ?? null}, ${o.occurredAt ?? null}, ${o.allowNegative ?? false}, ${t.json(lines as postgres.JSONValue)})`
    if (o.sleep) await t`select pg_sleep(${o.sleep})`
    return r as unknown as Result
  })
}

function reverse(postingId: string, o: Opts = {}): Promise<Result> {
  return withTenant(api, ids[`org_${o.org ?? 'a'}`]!, async (t) => {
    const [r] = await t`select * from reverse_stock_posting(${o.key ?? randomUUID()}, ${postingId}, ${o.actor ?? ids.user_a!}, ${o.reason === undefined ? 'Posted in error' : o.reason})`
    return r as unknown as Result
  })
}

const onHand = async (batchId: string, location = ids.store_a!) =>
  Number((await owner`select coalesce(sum(on_hand), 0) as n from stock_balances where batch_id = ${batchId} and location_id = ${location}`)[0]!.n)
const movements = (postingId: string) =>
  owner`select movement_type, location_id, batch_id, quantity, line_no, reverses_movement_id, idempotency_key, occurred_at from inventory_movements where posting_id = ${postingId} order by line_no`
const err = (code: string) => expect.objectContaining({ code })

describe('AC-14: post_stock is the only way to write the ledger', () => {
  it('posts a document as one posting with numbered movements, and projects the balances', async () => {
    const b = await batch()
    const r = await post([line(b, 100), line(b, 20)], { doc: 'GRN-1' })
    expect(r.replayed).toBe(false)
    const ms = await movements(r.posting_id)
    expect(ms.map((m) => [m.movement_type, m.quantity, m.line_no])).toEqual([
      ['purchase_receipt', 100, 1],
      ['purchase_receipt', 20, 2],
    ])
    expect(await onHand(b)).toBe(120)
    const [p] = await owner`select document_type, document_id, actor_user_id from stock_postings where id = ${r.posting_id}`
    expect(p).toMatchObject({ document_type: 'purchase_receipt', document_id: 'GRN-1', actor_user_id: ids.user_a })
  })

  it('the app role cannot write movements or postings directly; nobody changes or deletes them', async () => {
    const b = await batch()
    const r = await post([line(b, 5)])
    await expect(
      withTenant(api, ids.org_a!, (t) => t`insert into inventory_movements (organization_id, movement_type, location_id, batch_id, quantity, reason,
        source_document_type, source_document_id, actor_user_id, idempotency_key, occurred_at)
        values (${ids.org_a!}, 'adjustment', ${ids.store_a!}, ${b}, 1, 'x', 'x', 'x', ${ids.user_a!}, ${randomUUID()}, now())`),
    ).rejects.toThrow(/permission denied/)
    await expect(withTenant(api, ids.org_a!, (t) => t`insert into stock_postings (organization_id, idempotency_key, document_type, document_id, actor_user_id, occurred_at, request_hash)
      values (${ids.org_a!}, ${randomUUID()}, 'adjustment', 'x', ${ids.user_a!}, now(), 'x')`)).rejects.toThrow(/permission denied/)
    await expect(withTenant(api, ids.org_a!, (t) => t`update stock_balances set on_hand = 999 where batch_id = ${b}`)).rejects.toThrow(/permission denied/)
    await expect(owner`update inventory_movements set quantity = 6 where posting_id = ${r.posting_id}`).rejects.toThrow(/append-only|not allowed|cannot/i)
    await expect(owner`delete from inventory_movements where posting_id = ${r.posting_id}`).rejects.toThrow(/append-only|not allowed|cannot/i)
    await expect(owner`update stock_postings set document_id = 'changed' where id = ${r.posting_id}`).rejects.toThrow(/append-only|not allowed|cannot/i)
    await expect(owner`delete from stock_postings where id = ${r.posting_id}`).rejects.toThrow(/append-only|not allowed|cannot/i)
  })

  it('the functions run as their owner with a fixed search_path; only hola_app may execute them, never PUBLIC', async () => {
    const fns = await owner`select p.proname, p.prosecdef, p.proconfig,
        has_function_privilege('hola_app', p.oid, 'execute') as app,
        exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public
      from pg_proc p where p.proname in ('post_stock', 'reverse_stock_posting') order by p.proname`
    expect(fns.map((f) => [f.proname, f.prosecdef, (f.proconfig as string[]).some((c) => c.startsWith('search_path=')), f.app, f.public])).toEqual([
      ['post_stock', true, true, true, false],
      ['reverse_stock_posting', true, true, true, false],
    ])
  })
})

describe('tenancy (AC-01): the organization comes from the session, never a parameter', () => {
  it('refuses a call with no organization in the session', async () => {
    const b = await batch()
    await expect(
      api.begin((t) => t`select * from post_stock(${randomUUID()}, 'purchase_receipt', 'x', ${ids.user_a!}, null, null, false, ${t.json([line(b, 1)] as postgres.JSONValue)})`),
    ).rejects.toThrow(/No organization/)
  })

  it('refuses another organization\'s location, batch or actor, and a suspended actor', async () => {
    const mine = await batch()
    const theirs = await batch('b')
    await expect(post([line(theirs, 1)])).rejects.toThrow(/another organization/)
    await expect(post([line(mine, 1, 'purchase_receipt', ids.store_b!)])).rejects.toThrow(/another organization/)
    await expect(post([line(mine, 1)], { actor: ids.user_b! })).rejects.toThrow(/active user of this organization/)
    await expect(post([line(mine, 1)], { actor: ids.suspended_a! })).rejects.toThrow(/active user of this organization/)
    expect(await onHand(mine)).toBe(0)
  })
})

describe('AC-18: one posting per idempotency key', () => {
  it('the same request again returns the same posting and posts nothing twice', async () => {
    const b = await batch()
    const key = randomUUID()
    const first = await post([line(b, 10)], { key, doc: 'GRN-2' })
    const again = await post([line(b, 10)], { key, doc: 'GRN-2' })
    expect(again).toEqual({ posting_id: first.posting_id, replayed: true })
    expect(await onHand(b)).toBe(10)
  })

  it('the same key with different content is refused', async () => {
    const b = await batch()
    const key = randomUUID()
    await post([line(b, 10)], { key, doc: 'GRN-3' })
    await expect(post([line(b, 11)], { key, doc: 'GRN-3' })).rejects.toEqual(err('HLK01'))
    await expect(post([line(b, 10)], { key, doc: 'GRN-4' })).rejects.toEqual(err('HLK01'))
    expect(await onHand(b)).toBe(10)
  })

  it('two identical requests at the same time make one posting, and both get it', async () => {
    const b = await batch()
    const key = randomUUID()
    const [x, y] = await Promise.all([post([line(b, 7)], { key, doc: 'GRN-5', sleep: 0.3 }), post([line(b, 7)], { key, doc: 'GRN-5' })])
    expect(x.posting_id).toBe(y.posting_id)
    expect([x.replayed, y.replayed].sort()).toEqual([false, true])
    expect(await movements(x.posting_id)).toHaveLength(1)
    expect(await onHand(b)).toBe(7)
  })

  it('AC-09: two lines on the same batch and location in one posting are both posted (one box and three tablets)', async () => {
    const b = await batch()
    await post([line(b, 50)])
    const r = await post([line(b, -20), line(b, -3)], { type: 'sale' })
    expect((await movements(r.posting_id)).map((m) => [m.batch_id, m.quantity])).toEqual([
      [b, -20],
      [b, -3],
    ])
    expect(await onHand(b)).toBe(27)
  })
})

describe('AC-14, AC-07: what a posting may contain', () => {
  it('each movement type has its direction; a move between locations nets to zero per batch', async () => {
    const b = await batch()
    await post([line(b, 10)])
    await expect(post([line(b, 1, 'sale')], { type: 'sale' })).rejects.toEqual(err('HLV01'))
    await expect(post([line(b, -1, 'purchase_receipt')])).rejects.toEqual(err('HLV01'))
    await expect(post([line(b, -2, 'quarantine'), line(b, 1, 'quarantine', ids.quar_a!)], { type: 'quarantine', reason: 'Damaged' })).rejects.toEqual(err('HLV01'))
    // Never between sites: that is a transfer (security review of PR A).
    await expect(post([line(b, -2, 'quarantine'), line(b, 2, 'quarantine', ids.quar2_a!)], { type: 'quarantine', reason: 'Damaged' })).rejects.toEqual(err('HLV01'))
    const q = await post([line(b, -2, 'quarantine'), line(b, 2, 'quarantine', ids.quar_a!)], { type: 'quarantine', reason: 'Damaged' })
    expect(await onHand(b)).toBe(8)
    expect(await onHand(b, ids.quar_a!)).toBe(2)
    expect(q.replayed).toBe(false)
  })

  it('refuses reversal movements and reversal documents (only reverse_stock_posting makes them), and malformed lines', async () => {
    const b = await batch()
    await expect(post([line(b, 1, 'reversal')])).rejects.toEqual(err('HLV01'))
    await expect(post([line(b, 1)], { type: 'reversal' })).rejects.toEqual(err('HLV01'))
    await expect(post([])).rejects.toEqual(err('HLV01'))
    await expect(post(Array.from({ length: 501 }, () => line(b, 1)))).rejects.toEqual(err('HLV01'))
    await expect(post([{ ...line(b, 1), quantity: 1.5 }])).rejects.toEqual(err('HLV01'))
    await expect(post([{ ...line(b, 1), quantity: 0 }])).rejects.toEqual(err('HLV01'))
    await expect(post([{ ...line(b, 1), quantity: '1' }])).rejects.toEqual(err('HLV01'))
    await expect(post([{ ...line(b, 1), extra: true }])).rejects.toEqual(err('HLV01'))
    await expect(post([line(b, 1)], { key: '' })).rejects.toEqual(err('HLV01'))
    expect(await onHand(b)).toBe(0)
  })

  it('an adjustment, quarantine or release needs a reason of 3 to 200 characters', async () => {
    const b = await batch()
    await post([line(b, 5)])
    await expect(post([line(b, -1, 'adjustment')], { type: 'adjustment' })).rejects.toEqual(err('HLV01'))
    await expect(post([line(b, -1, 'adjustment')], { type: 'adjustment', reason: '    ' })).rejects.toEqual(err('HLV01'))
    await expect(post([line(b, -1, 'quarantine'), line(b, 1, 'quarantine', ids.quar_a!)], { type: 'quarantine' })).rejects.toEqual(err('HLV01'))
    await post([line(b, -1, 'adjustment')], { type: 'adjustment', reason: 'Broken bottle' })
    expect(await onHand(b)).toBe(4)
  })

  it('an online posting happens at the server\'s time; only a recorded sale event names the counter\'s time', async () => {
    const b = await batch()
    const r = await post([line(b, 5)])
    const [m] = await movements(r.posting_id)
    expect(Math.abs((m!.occurred_at as Date).getTime() - Date.now())).toBeLessThan(60_000)
    const earlier = new Date(Date.now() - 3_600_000).toISOString()
    await expect(post([line(b, 1)], { occurredAt: earlier })).rejects.toEqual(err('HLV01'))
    // A backdated sale with no recorded sale event behind it is refused (security review of PR A).
    await expect(post([line(b, -1)], { type: 'sale', occurredAt: earlier })).rejects.toEqual(err('HLV01'))
    const event = await saleEvent(earlier)
    const sale = await post([line(b, -1)], { type: 'sale', occurredAt: earlier, key: event })
    expect(((await movements(sale.posting_id))[0]!.occurred_at as Date).toISOString()).toBe(earlier)
    const future = new Date(Date.now() + 3_600_000).toISOString()
    await expect(post([line(b, -1)], { type: 'sale', occurredAt: future, key: await saleEvent(future) })).rejects.toEqual(err('HLV01'))
  })
})

describe('AC-14: negative stock (spec §7.4)', () => {
  it('an online outflow beyond the stock is refused, and nothing is posted', async () => {
    const b = await batch()
    await post([line(b, 3)])
    const key = randomUUID()
    await expect(post([line(b, -4)], { type: 'sale', key })).rejects.toEqual(err('HLN01'))
    expect(await onHand(b)).toBe(3)
    expect(await owner`select 1 from stock_postings where idempotency_key = ${key}`).toHaveLength(0)
  })

  it('two outflows at the same time on the last unit: one succeeds, one is refused', async () => {
    const b = await batch()
    await post([line(b, 1)])
    const results = await Promise.allSettled([post([line(b, -1)], { type: 'sale', sleep: 0.3 }), post([line(b, -1)], { type: 'sale' })])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toEqual(err('HLN01'))
    expect(await onHand(b)).toBe(0)
  })

  it('a replayed offline sale may go negative; the shortfall shows as an exception, never silently', async () => {
    const b = await batch()
    await post([line(b, 2)])
    const occurredAt = new Date(Date.now() - 600_000).toISOString()
    await expect(post([line(b, -5)], { type: 'adjustment', reason: 'Recount', allowNegative: true })).rejects.toEqual(err('HLV01'))
    await expect(post([line(b, -5)], { type: 'sale', allowNegative: true })).rejects.toEqual(err('HLV01'))
    // Only for a sale event the server recorded, with the same key, time, actor and premises.
    await expect(post([line(b, -5)], { type: 'sale', occurredAt, allowNegative: true })).rejects.toEqual(err('HLV01'))
    const event = await saleEvent(occurredAt)
    await expect(post([line(b, -5)], { type: 'sale', occurredAt: new Date(Date.parse(occurredAt) - 1000).toISOString(), allowNegative: true, key: event })).rejects.toEqual(err('HLV01'))
    await expect(post([line(b, -5)], { type: 'sale', occurredAt, allowNegative: true, key: await saleEvent(occurredAt, ids.user_a!, ids.prem2_a!) })).rejects.toEqual(err('HLV01'))
    await post([line(b, -5)], { type: 'sale', occurredAt, allowNegative: true, key: event })
    expect(await onHand(b)).toBe(-3)
    const ex = await withTenant(api, ids.org_a!, (t) => t`select on_hand from negative_stock_exceptions where batch_id = ${b}`)
    expect(ex.map((e) => e.on_hand)).toEqual([-3])
  })
})

describe('AC-18: a repeat is answered before anything is checked again (security review of PR A)', () => {
  it('a retry gets the original posting even after its actor was suspended', async () => {
    const [u] = await owner`insert into users (organization_id, full_name) values (${ids.org_a!}, 'Soon suspended') returning id`
    const b = await batch()
    const key = randomUUID()
    const first = await post([line(b, 4)], { key, actor: u!.id, doc: 'GRN-S' })
    await owner`update users set status = 'Suspended' where id = ${u!.id}`
    expect(await post([line(b, 4)], { key, actor: u!.id, doc: 'GRN-S' })).toEqual({ posting_id: first.posting_id, replayed: true })
    await expect(post([line(b, 4)], { actor: u!.id, doc: 'GRN-T' })).rejects.toEqual(err('HLT01'))
    const rev = randomUUID()
    const reversed = await reverse(first.posting_id, { key: rev })
    expect(await reverse(first.posting_id, { key: rev })).toEqual({ posting_id: reversed.posting_id, replayed: true })
  })

  it('a sale made offline by a cashier suspended before the counter synced is still posted', async () => {
    const [u] = await owner`insert into users (organization_id, full_name, status) values (${ids.org_a!}, 'Suspended cashier', 'Suspended') returning id`
    const b = await batch()
    await post([line(b, 2)])
    const occurredAt = new Date(Date.now() - 900_000).toISOString()
    const event = await saleEvent(occurredAt, u!.id)
    await post([line(b, -1)], { type: 'sale', occurredAt, allowNegative: true, key: event, actor: u!.id })
    expect(await onHand(b)).toBe(1)
  })
})

describe('AC-14: a posting is corrected by reversing it whole', () => {
  it('reverses every line, linked to the line it reverses; the balances go back', async () => {
    const b = await batch()
    const c = await batch()
    const r = await post([line(b, 10), line(c, 4)], { doc: 'GRN-6' })
    const rev = await reverse(r.posting_id)
    const original = await owner`select id from inventory_movements where posting_id = ${r.posting_id} order by line_no`
    const ms = await movements(rev.posting_id)
    expect(ms.map((m) => [m.movement_type, m.batch_id, m.quantity, m.reverses_movement_id])).toEqual([
      ['reversal', b, -10, original[0]!.id],
      ['reversal', c, -4, original[1]!.id],
    ])
    expect([await onHand(b), await onHand(c)]).toEqual([0, 0])
    const [p] = await owner`select document_type, reverses_posting_id, reason from stock_postings where id = ${rev.posting_id}`
    expect(p).toMatchObject({ document_type: 'reversal', reverses_posting_id: r.posting_id, reason: 'Posted in error' })
  })

  it('a posting is reversed at most once; a reversal is never reversed; a retry returns the same reversal', async () => {
    const b = await batch()
    const r = await post([line(b, 10)])
    const key = randomUUID()
    const rev = await reverse(r.posting_id, { key })
    expect(await reverse(r.posting_id, { key })).toEqual({ posting_id: rev.posting_id, replayed: true })
    await expect(reverse(r.posting_id)).rejects.toEqual(err('HLR01'))
    await expect(reverse(rev.posting_id)).rejects.toEqual(err('HLR01'))
    await expect(reverse(r.posting_id, { key, reason: 'Another reason' })).rejects.toEqual(err('HLK01'))
    expect(await onHand(b)).toBe(0)
  })

  it('needs a reason, and refuses a reversal that would make a balance negative (correct it with an adjustment instead)', async () => {
    const b = await batch()
    const receipt = await post([line(b, 10)])
    await post([line(b, -8)], { type: 'sale' })
    await expect(reverse(receipt.posting_id, { reason: 'x' })).rejects.toEqual(err('HLV01'))
    await expect(reverse(receipt.posting_id)).rejects.toEqual(err('HLN01'))
    expect(await onHand(b)).toBe(2)
  })

  it('cannot reverse another organization\'s posting', async () => {
    const theirs = await post([line(await batch('b'), 3, 'purchase_receipt', ids.store_b!)], { org: 'b' })
    await expect(reverse(theirs.posting_id)).rejects.toEqual(err('HLR01'))
  })

  it('two reversals of one posting at the same time, with different keys: one succeeds, one is refused', async () => {
    const b = await batch()
    const r = await post([line(b, 6)])
    const results = await Promise.allSettled([reverse(r.posting_id), reverse(r.posting_id)])
    expect(results.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect((results.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toEqual(err('HLR01'))
    expect(await onHand(b)).toBe(0)
  })

  it('the database refuses a second reversal of one movement, whatever the path', async () => {
    const [ix] = await owner`select indexdef from pg_indexes where tablename = 'inventory_movements' and indexdef like '%reverses_movement_id%' and indexdef like '%UNIQUE%'`
    expect(ix).toBeTruthy()
  })
})

describe('AC-14: postings never deadlock on each other', () => {
  it('two postings touching the same balances in opposite line order, at the same time, both complete', async () => {
    const x = await batch()
    const y = await batch()
    await post([line(x, 10), line(y, 10)])
    const results = await Promise.all([
      post([line(x, -1), line(y, -1)], { type: 'sale', sleep: 0.2 }),
      post([line(y, -1), line(x, -1)], { type: 'sale', sleep: 0.2 }),
      post([line(y, -1), line(x, -1)], { type: 'sale' }),
    ])
    expect(results.every((r) => !r.replayed)).toBe(true)
    expect([await onHand(x), await onHand(y)]).toEqual([7, 7])
  })
})

describe('AC-14: the projection always equals the ledger (property test)', () => {
  it('random postings and reversals leave balances equal to the sum of movements, with no drift', async () => {
    // A small seeded generator (mulberry32) keeps the run repeatable without a test dependency.
    let seed = 20261214
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296
    }
    const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!
    const batches = [await batch(), await batch(), await batch()]
    const locations = [ids.store_a!, ids.quar_a!]
    const posted: string[] = []
    for (let i = 0; i < 80; i++) {
      const roll = rand()
      try {
        if (roll < 0.15 && posted.length) await reverse(pick(posted))
        else if (roll < 0.55) {
          const n = 1 + Math.floor(rand() * 3)
          posted.push((await post(Array.from({ length: n }, () => line(pick(batches), 1 + Math.floor(rand() * 50), 'purchase_receipt', pick(locations))))).posting_id)
        } else if (roll < 0.85) posted.push((await post([line(pick(batches), -(1 + Math.floor(rand() * 30)))], { type: 'sale' })).posting_id)
        else {
          const b = pick(batches)
          const q = 1 + Math.floor(rand() * 10)
          posted.push((await post([line(b, -q, 'quarantine'), line(b, q, 'quarantine', ids.quar_a!)], { type: 'quarantine', reason: 'Damaged' })).posting_id)
        }
      } catch (e) {
        // Refusals (not enough stock, already reversed) are expected; anything else is a failure.
        if (!['HLN01', 'HLR01'].includes((e as { code?: string }).code ?? '')) throw e
      }
    }
    const rows = await owner`select b.location_id, b.batch_id, b.on_hand, coalesce(m.total, 0)::int as total
      from stock_balances b left join (select location_id, batch_id, sum(quantity) as total from inventory_movements group by 1, 2) m using (location_id, batch_id)
      where b.batch_id = any(${batches}::uuid[])`
    for (const r of rows) expect([r.batch_id, r.on_hand]).toEqual([r.batch_id, r.total])
    expect(rows.every((r) => r.on_hand >= 0)).toBe(true)
    expect(await withTenant(api, ids.org_a!, (t) => t`select * from stock_balance_drift`)).toEqual([])
  })
})
