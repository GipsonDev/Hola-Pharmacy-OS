/**
 * Batches and opening stock in the database (migration 0025, Phase 2 Step 2.5 PR A, decided 14 Dec 2026,
 * provisional until the superintendent pharmacist signs off; spec §7.2, §7.5; AC-07, AC-14). The API decides who
 * may act (packages/rules batches.ts); these hold even if it skipped a check: allowed status moves only, a dated
 * history of every status, unblocking only by the pharmacist in charge at every premises holding the batch, a
 * frozen batch identity, and opening stock once per batch and location, before the premises' first sale.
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
apiUrl.username = 'hola_api_batchtest'
apiUrl.password = 'hola_api_batchtest_pw'
let api: postgres.Sql
const ids: Record<string, string> = {}
const asA = <T>(work: (t: postgres.TransactionSql) => Promise<T>) => withTenant(api, ids.org_a!, work)

async function credential(userId: string, premisesId: string) {
  const doc = randomUUID()
  await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${doc}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${ids.org_a! + '/' + doc}, ${userId})`
  await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
    values (${ids.org_a!}, ${userId}, ${premisesId}, 'Pharmacist', ${'DEMO-' + randomUUID().slice(0, 8)}, 'Fictional council (demo)', 'Verified', '2030-12-31', ${doc}, ${ids.owner_a!})`
}

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = postgres(apiUrl.toString(), { max: 4, onnotice: () => {} })
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Batches db ' + org}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    ids[`org_${org}`] = o!.id
    for (const k of ['1', '2']) {
      const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
        values (${o!.id}, ${le!.id}, ${'B' + randomUUID().slice(0, 6)}, ${'Branch ' + k}, 'Retail Pharmacy') returning id`
      const [store] = await owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${o!.id}, ${p!.id}, 'Store', 'Store') returning id`
      Object.assign(ids, { [`prem${k}_${org}`]: p!.id, [`store${k}_${org}`]: store!.id })
    }
    const [prod] = await owner`insert into master_products (organization_id, generic_name, base_unit, demo) values (${o!.id}, 'Demo amoxicillin 250 mg', 'capsule', true) returning id`
    // A warehouse with a store, to show warehouse stock is never released or unblocked yet.
    const [wh] = await owner`insert into warehouses (organization_id, legal_entity_id, name) values (${o!.id}, ${le!.id}, 'Central') returning id`
    const [whStore] = await owner`insert into stock_locations (organization_id, warehouse_id, name, kind, sellable) values (${o!.id}, ${wh!.id}, 'Bulk', 'Store', false) returning id`
    const [whQuar] = await owner`insert into stock_locations (organization_id, warehouse_id, name, kind, sellable) values (${o!.id}, ${wh!.id}, 'Hold', 'Quarantine', false) returning id`
    const [quar1] = await owner`insert into stock_locations (organization_id, premises_id, name, kind, sellable) values (${o!.id}, ${ids[`prem1_${org}`]!}, 'Quarantine', 'Quarantine', false) returning id`
    Object.assign(ids, { [`wh_${org}`]: whStore!.id, [`whquar_${org}`]: whQuar!.id, [`quar1_${org}`]: quar1!.id })
    ids[`product_${org}`] = prod!.id
  }
  const people: Array<[string, string, string | null]> = [
    ['owner_a', 'Owner', null],
    ['gm1', 'General Manager', 'prem1_a'],
    ['pic1', 'Superintendent / PIC', 'prem1_a'],
    ['pic12', 'Superintendent / PIC', 'prem1_a'],
    ['nocred', 'Superintendent / PIC', 'prem1_a'],
  ]
  for (const [k, role, prem] of people) {
    const [u] = await owner`insert into users (organization_id, full_name) values (${ids.org_a!}, ${k}) returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${ids.org_a!}, ${u!.id}, ${role}, ${prem ? ids[prem]! : null})`
    ids[k] = u!.id
  }
  await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${ids.org_a!}, ${ids.pic12!}, 'Superintendent / PIC', ${ids.prem2_a!})`
  await credential(ids.pic1!, ids.prem1_a!)
  await credential(ids.pic12!, ids.prem1_a!)
  await credential(ids.pic12!, ids.prem2_a!)
})

afterAll(async () => {
  await api?.end()
  await owner.end()
})

/** A batch made through the API role, as the API makes them. */
async function batch(number = 'L-' + randomUUID().slice(0, 8), expiry = '2028-06-30'): Promise<string> {
  const [b] = await asA((t) => t`insert into stock_batches (organization_id, product_id, batch_number, expiry, created_by)
    values (${ids.org_a!}, ${ids.product_a!}, ${number}, ${expiry}, ${ids.gm1!}) returning id`)
  return b!.id as string
}
/** Through change_batch_status, the only way the app changes a status; `from` defaults to the status now. */
async function setStatus(batchId: string, to: string, by: string, reason: string | null = 'Checked by the pharmacist', from?: string, reference: string | null = null, key = randomUUID()) {
  const current = from ?? ((await owner`select status from stock_batches where id = ${batchId}`)[0]!.status as string)
  const [r] = await asA((t) => t`select * from change_batch_status(${key}, ${batchId}, ${current}, ${to}, ${by}, ${reason}, ${reference})`)
  return r!.replayed as boolean
}
const history = (batchId: string) =>
  owner`select from_status, to_status, changed_by, reason from stock_batch_status_changes where batch_id = ${batchId} order by changed_at, to_status`
const post = (type: string, lines: unknown[], key = randomUUID(), actor = ids.gm1!) =>
  asA((t) => t`select * from post_stock(${key}, ${type}, ${'DOC-' + key.slice(0, 6)}, ${actor}, ${['adjustment', 'quarantine', 'release'].includes(type) ? 'Count correction' : null}, null, false, ${t.json(lines as postgres.JSONValue)})`).then((r) => r[0]!)
const line = (movementType: string, batchId: string, quantity: number, location = ids.store1_a!) => ({ movement_type: movementType, location_id: location, batch_id: batchId, quantity })
const err = (code: string) => expect.objectContaining({ code })

/** Waits until some session is blocked by the session `pid` (scoped to this test's transactions, not database-wide). */
async function blockedBy(pid: number) {
  for (let i = 0; i < 150; i++) {
    const [w] = await owner`select count(*)::int as n from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))`
    if (w!.n > 0) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('the other session never waited on the lock')
}

describe('AC-07: a batch\'s status moves only as allowed, with a dated history', () => {
  it('a new batch starts Available; each change is recorded with who, when and why', async () => {
    const b = await batch()
    await setStatus(b, 'Quarantined', ids.gm1!, 'Damaged packaging seen')
    expect(await history(b)).toEqual([
      { from_status: null, to_status: 'Available', changed_by: ids.gm1, reason: null },
      { from_status: 'Available', to_status: 'Quarantined', changed_by: ids.gm1, reason: 'Damaged packaging seen' },
    ])
  })

  it('refuses a move the table does not allow, even for the database owner: Recalled and Damaged are final', async () => {
    const b = await batch()
    await setStatus(b, 'Recalled', ids.pic1!, 'Manufacturer recall notice')
    await expect(setStatus(b, 'Available', ids.pic1!)).rejects.toThrow(/cannot move from Recalled to Available/)
    await expect(owner`update stock_batches set status = 'Available' where id = ${b}`).rejects.toThrow(/cannot move from Recalled to Available/)
    const d = await batch()
    await setStatus(d, 'Damaged', ids.gm1!, 'Water damage')
    await expect(setStatus(d, 'Quarantined', ids.gm1!, 'Second look')).rejects.toThrow(/cannot move from Damaged/)
  })

  it('a change through the API names an active person of the organization and a reason', async () => {
    const b = await batch()
    await expect(setStatus(b, 'Quarantined', ids.gm1!, null)).rejects.toThrow(/reason/)
    await expect(setStatus(b, 'Quarantined', ids.gm1!, '  ')).rejects.toThrow(/reason/)
    // The app never updates a batch row itself, so it can never leave a previous person's name as the actor.
    await expect(asA((t) => t`update stock_batches set status = 'Quarantined', status_reason = 'Damaged' where id = ${b}`)).rejects.toThrow(/permission denied/)
    const [stranger] = await owner`insert into users (organization_id, full_name) values (${ids.org_b!}, 'Other org') returning id`
    await expect(setStatus(b, 'Quarantined', stranger!.id, 'Damaged')).rejects.toThrow(/active user of this organization/)
  })

  it('AC-18: a repeat with the same key is answered, never applied twice, even after a change in between (security re-check N1)', async () => {
    const b = await batch()
    const key = randomUUID()
    expect(await setStatus(b, 'Quarantined', ids.pic1!, 'Damaged packaging seen', 'Available', 'TMDA-NOTICE-1', key)).toBe(false)
    expect(await setStatus(b, 'Quarantined', ids.pic1!, 'Damaged packaging seen', 'Available', 'TMDA-NOTICE-1', key)).toBe(true)
    // The pharmacist releases; the Owner quarantines it again; the pharmacist's lost release is retried: answered, not re-applied.
    const release = randomUUID()
    await setStatus(b, 'Available', ids.pic1!, 'Checked: packaging only', 'Quarantined', null, release)
    await setStatus(b, 'Quarantined', ids.owner_a!, 'Second complaint', 'Available')
    expect(await setStatus(b, 'Available', ids.pic1!, 'Checked: packaging only', 'Quarantined', null, release)).toBe(true)
    expect((await owner`select status from stock_batches where id = ${b}`)[0]!.status).toBe('Quarantined')
    // The same key for another change is refused; a stale form (another key) is refused.
    await expect(setStatus(b, 'Recalled', ids.pic1!, 'Recall notice', 'Quarantined', null, key)).rejects.toEqual(err('HLK01'))
    await expect(setStatus(b, 'Recalled', ids.pic1!, 'Recall notice', 'Available')).rejects.toEqual(err('HLB01'))
    expect((await history(b)).length).toBe(4)
    const [h] = await owner`select reference from stock_batch_status_changes where batch_id = ${b} and from_status = 'Available' order by changed_at limit 1`
    expect(h!.reference).toBe('TMDA-NOTICE-1')
  })

  it('a batch\'s product is of its own organization', async () => {
    await expect(
      asA((t) => t`insert into stock_batches (organization_id, product_id, batch_number, expiry, created_by)
        values (${ids.org_a!}, ${ids.product_b!}, ${'X-' + randomUUID().slice(0, 6)}, '2028-06-30', ${ids.gm1!})`),
    ).rejects.toEqual(err('HLT01'))
  })

  it('the history is the database\'s own record: the app reads it, nobody writes, changes or deletes it', async () => {
    const b = await batch()
    await expect(asA((t) => t`insert into stock_batch_status_changes (organization_id, batch_id, to_status, changed_at) values (${ids.org_a!}, ${b}, 'Recalled', now())`)).rejects.toThrow(/permission denied/)
    await expect(owner`update stock_batch_status_changes set reason = 'x' where batch_id = ${b}`).rejects.toThrow(/append-only/)
    await expect(owner`delete from stock_batch_status_changes where batch_id = ${b}`).rejects.toThrow(/append-only/)
    expect(await withTenant(api, ids.org_b!, (t) => t`select 1 from stock_batch_status_changes where batch_id = ${b}`)).toEqual([])
  })
})

describe('AC-07, non-negotiable 6: unblocking a batch needs the pharmacist in charge at every premises holding it', () => {
  it('an unblock waits for a posting in flight and sees the premises it adds (security re-check M2)', async () => {
    const b = await batch()
    await post('purchase_receipt', [line('purchase_receipt', b, 5)])
    await setStatus(b, 'Quarantined', ids.pic1!, 'Supplier query')
    // A receipt at premises 2 is in flight (its transaction holds the batch) while pic1, in charge at premises 1 only, unblocks.
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    let posted: (pid: number) => void = () => {}
    const receiptPosted = new Promise<number>((r) => (posted = r))
    const receipt = asA(async (t) => {
      await t`select * from post_stock(${randomUUID()}, 'purchase_receipt', 'GRN-RACE', ${ids.gm1!}, null, null, false, ${t.json([line('purchase_receipt', b, 3, ids.store2_a!)] as postgres.JSONValue)})`
      const [me] = await t`select pg_backend_pid() as pid`
      posted(me!.pid as number)
      await held
    })
    // The receipt holds the batch first; only then does the unblock start (the order is forced, not hoped for).
    const holder = await receiptPosted
    const unblock = setStatus(b, 'Available', ids.pic1!, 'Supplier confirmed')
    await blockedBy(holder)
    release()
    await receipt
    await expect(unblock).rejects.toEqual(err('HLA01'))
  })

  it('held at one premises: its pharmacist in charge releases it; a PIC without a credential, a GM or the Owner cannot', async () => {
    const b = await batch()
    await post('purchase_receipt', [line('purchase_receipt', b, 10)])
    await setStatus(b, 'Quarantined', ids.gm1!, 'Damaged packaging seen')
    for (const who of ['gm1', 'nocred', 'owner_a']) await expect(setStatus(b, 'Available', ids[who]!)).rejects.toEqual(err('HLA01'))
    await setStatus(b, 'Available', ids.pic1!)
    expect((await history(b)).at(-1)).toMatchObject({ from_status: 'Quarantined', to_status: 'Available', changed_by: ids.pic1 })
    // The credential that made it lawful is recorded with the unblock (compliance review M4).
    const [h] = await owner`select credential_ids from stock_batch_status_changes where batch_id = ${b} and to_status = 'Available' and from_status is not null`
    const [cred] = await owner`select id from professional_credentials where user_id = ${ids.pic1!}`
    expect(h!.credential_ids).toEqual([cred!.id])
  })

  it('held at two premises: only a pharmacist in charge at both unblocks it (block one premises with a quarantine move instead)', async () => {
    const b = await batch()
    await post('purchase_receipt', [line('purchase_receipt', b, 5), line('purchase_receipt', b, 5, ids.store2_a!)])
    await setStatus(b, 'Suspended', ids.gm1!, 'Supplier query')
    await expect(setStatus(b, 'Available', ids.pic1!)).rejects.toEqual(err('HLA01'))
    await setStatus(b, 'Available', ids.pic12!)
  })

  it('held nowhere: a pharmacist in charge at any premises releases it; blocking is open to any active person', async () => {
    const b = await batch()
    await setStatus(b, 'Quarantined', ids.gm1!, 'Damaged packaging seen')
    await expect(setStatus(b, 'Available', ids.gm1!)).rejects.toEqual(err('HLA01'))
    await setStatus(b, 'Available', ids.pic1!)
  })
})

describe('AC-07: warehouses have no pharmacist in charge yet (decided 14 Dec 2026)', () => {
  it('a batch with stock at a warehouse is not unblocked, even by a pharmacist in charge everywhere else', async () => {
    const b = await batch()
    await post('purchase_receipt', [line('purchase_receipt', b, 5, ids.wh_a!)])
    await setStatus(b, 'Quarantined', ids.gm1!, 'Supplier query')
    await expect(setStatus(b, 'Available', ids.pic12!)).rejects.toEqual(err('HLA01'))
  })

  it('stock is never released at a warehouse', async () => {
    const b = await batch()
    await post('purchase_receipt', [line('purchase_receipt', b, 5, ids.whquar_a!)])
    // A warehouse location is never sellable, so this fails the direction check before the authority check.
    await expect(post('release', [line('release', b, -2, ids.whquar_a!), line('release', b, 2, ids.wh_a!)], randomUUID(), ids.pic12!)).rejects.toMatchObject({
      code: expect.stringMatching(/^(HLA01|HLV01)$/),
    })
  })
})

describe('AC-07: stock leaves a quarantine location only by a release, by the pharmacist in charge (reviews of PR A)', () => {
  async function quarantined() {
    const b = await batch()
    await post('purchase_receipt', [line('purchase_receipt', b, 10)])
    const q = await post('quarantine', [line('quarantine', b, -4), line('quarantine', b, 4, ids.quar1_a!)])
    return { b, q }
  }

  it('the database refuses a release posted by anyone but the pharmacist in charge there', async () => {
    const { b } = await quarantined()
    const release = (who: string) => post('release', [line('release', b, -1, ids.quar1_a!), line('release', b, 1)], randomUUID(), ids[who]!)
    for (const who of ['gm1', 'nocred', 'owner_a']) await expect(release(who)).rejects.toEqual(err('HLA01'))
    await release('pic1')
  })

  it('a quarantine moves stock into a quarantine location and a release out of one, never the other way (re-checks N1/N2)', async () => {
    const { b } = await quarantined()
    // A "quarantine" that takes stock out of quarantine, or a "release" that puts it in: refused by the database.
    await expect(post('quarantine', [line('quarantine', b, -1, ids.quar1_a!), line('quarantine', b, 1)])).rejects.toEqual(err('HLV01'))
    await expect(post('release', [line('release', b, -1), line('release', b, 1, ids.quar1_a!)], randomUUID(), ids.pic1!)).rejects.toEqual(err('HLV01'))
  })

  it('a release of a blocked or expired batch is refused under the lock, even by the pharmacist in charge', async () => {
    const { b } = await quarantined()
    await setStatus(b, 'Recalled', ids.pic1!, 'Recall notice')
    await expect(post('release', [line('release', b, -1, ids.quar1_a!), line('release', b, 1)], randomUUID(), ids.pic1!)).rejects.toEqual(err('HLV01'))
  })

  it('no adjustment in a quarantine location', async () => {
    const { b } = await quarantined()
    await expect(post('adjustment', [line('adjustment', b, -4, ids.quar1_a!)])).rejects.toEqual(err('HLV01'))
    await expect(post('adjustment', [line('adjustment', b, 1, ids.quar1_a!)])).rejects.toEqual(err('HLV01'))
  })

  it('reversing a quarantine posting is a release: the pharmacist in charge only, and never for a blocked or expired batch', async () => {
    const { q } = await quarantined()
    const reverse = (who: string, postingId = q.posting_id) =>
      asA((t) => t`select * from reverse_stock_posting(${randomUUID()}, ${postingId}, ${ids[who]!}, 'Quarantined by mistake')`)
    await expect(reverse('gm1')).rejects.toEqual(err('HLA01'))
    await reverse('pic1')
    const other = await quarantined()
    await setStatus(other.b, 'Recalled', ids.pic1!, 'Recall notice')
    await expect(reverse('pic1', other.q.posting_id)).rejects.toEqual(err('HLV01'))
  })
})

describe('a batch\'s identity never changes', () => {
  it('the app cannot change product, number or expiry, nor create a batch that is not Available', async () => {
    const b = await batch()
    await expect(asA((t) => t`update stock_batches set expiry = '2029-01-01' where id = ${b}`)).rejects.toThrow(/permission denied/)
    await expect(asA((t) => t`update stock_batches set batch_number = 'X' where id = ${b}`)).rejects.toThrow(/permission denied/)
    await expect(
      asA((t) => t`insert into stock_batches (organization_id, product_id, batch_number, expiry, status, created_by)
        values (${ids.org_a!}, ${ids.product_a!}, ${'Q-' + randomUUID().slice(0, 6)}, '2028-06-30', 'Recalled', ${ids.gm1!})`),
    ).rejects.toThrow(/permission denied|starts Available/)
  })

  it('one batch per product and number in the organization', async () => {
    const number = 'DUP-' + randomUUID().slice(0, 6)
    await batch(number)
    await expect(batch(number, '2029-01-31')).rejects.toThrow(/duplicate key|unique/)
  })
})

describe('opening stock (owner\'s review of PR #37): once per batch and location, before the premises\' first sale', () => {
  it('once per batch and location; again only after the first one was reversed', async () => {
    const b = await batch()
    const first = await post('opening_stock', [line('adjustment', b, 12)])
    await expect(post('opening_stock', [line('adjustment', b, 3)])).rejects.toEqual(err('HLO01'))
    // Another location of the same batch is its own opening stock.
    await post('opening_stock', [line('adjustment', b, 4, ids.store2_a!)])
    await asA((t) => t`select * from reverse_stock_posting(${randomUUID()}, ${first.posting_id}, ${ids.gm1!}, 'Counted the wrong shelf')`)
    await post('opening_stock', [line('adjustment', b, 10)])
  })

  it('two opening stocks of one batch and location at the same time: one is refused', async () => {
    const b = await batch()
    const results = await Promise.allSettled([post('opening_stock', [line('adjustment', b, 5)]), post('opening_stock', [line('adjustment', b, 6)])])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toEqual(err('HLO01'))
  })

  it('a repeat of the same opening stock is answered as a repeat, not refused', async () => {
    const b = await batch()
    const key = randomUUID()
    const first = await post('opening_stock', [line('adjustment', b, 7)], key)
    expect(await post('opening_stock', [line('adjustment', b, 7)], key)).toEqual({ posting_id: first.posting_id, replayed: true })
  })

  it('never after a sale made offline and recorded, even before it is posted', async () => {
    const [p3] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      select organization_id, legal_entity_id, ${'C' + randomUUID().slice(0, 6)}, 'Branch 3', 'Retail Pharmacy' from premises where id = ${ids.prem1_a!} returning id`
    const [store3] = await owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${ids.org_a!}, ${p3!.id}, 'Store', 'Store') returning id`
    const [term] = await owner`insert into terminals (organization_id, premises_id, register_code, label, created_by) values (${ids.org_a!}, ${p3!.id}, 'R1', 'Counter', ${ids.gm1!}) returning id`
    await owner`insert into offline_sync_events (event_id, organization_id, terminal_id, sequence, schema_version, event_type, payload, status, outcome,
        premises_id, actor_user_id, occurred_at, synced_by_user_id)
      values (${randomUUID()}, ${ids.org_a!}, ${term!.id}, 1, 1, 'sale.committed', '{}'::jsonb, 'review_required', '{}'::jsonb, ${p3!.id}, ${ids.gm1!}, now(), ${ids.gm1!})`
    await expect(post('opening_stock', [line('adjustment', await batch(), 5, store3!.id)])).rejects.toEqual(err('HLO01'))
  })

  it('a first sale and an opening stock at one premises at the same time never both pass', async () => {
    const [p4] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      select organization_id, legal_entity_id, ${'D' + randomUUID().slice(0, 6)}, 'Branch 4', 'Retail Pharmacy' from premises where id = ${ids.prem1_a!} returning id`
    const [a] = await owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${ids.org_a!}, ${p4!.id}, 'Shelf A', 'Store') returning id`
    const [c] = await owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${ids.org_a!}, ${p4!.id}, 'Shelf C', 'Store') returning id`
    const sold = await batch()
    await post('opening_stock', [line('adjustment', sold, 5, a!.id)])
    const counted = await batch()
    // The sale's transaction holds the premises' lock (shared) until the opening stock is seen waiting for it.
    let finish: () => void = () => {}
    const done = new Promise<void>((r) => (finish = r))
    let posted: (pid: number) => void = () => {}
    const salePosted = new Promise<number>((r) => (posted = r))
    const sale = asA(async (t) => {
      await t`select * from post_stock(${randomUUID()}, 'sale', 'SALE-1', ${ids.gm1!}, null, null, false, ${t.json([line('sale', sold, -1, a!.id)] as postgres.JSONValue)})`
      const [me] = await t`select pg_backend_pid() as pid`
      posted(me!.pid as number)
      await done
    })
    const holder = await salePosted
    const opening = post('opening_stock', [line('adjustment', counted, 5, c!.id)])
    await blockedBy(holder)
    finish()
    await sale
    await expect(opening).rejects.toEqual(err('HLO01'))
  })

  it('never at a premises after its first sale', async () => {
    const sold = await batch()
    await post('opening_stock', [line('adjustment', sold, 5, ids.store2_a!)])
    await post('sale', [line('sale', sold, -1, ids.store2_a!)])
    const other = await batch()
    await expect(post('opening_stock', [line('adjustment', other, 5, ids.store2_a!)])).rejects.toEqual(err('HLO01'))
    // Another premises is not affected.
    await post('opening_stock', [line('adjustment', other, 5)])
  })
})
