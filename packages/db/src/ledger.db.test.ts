/**
 * Database-level guarantees (needs a real Postgres: DATABASE_URL, migrations applied).
 * Covers AC-01 tenant isolation, AC-14 append-only ledger, AC-18 idempotency,
 * and the ledger → balance projection.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { withTenant } from './index.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const admin = postgres(url, { max: 1, onnotice: () => {} })
let app: postgres.Sql
const ids: Record<string, string> = {}

beforeAll(async () => {
  // A non-superuser role, as the API uses in production: superusers bypass RLS.
  await admin.unsafe(`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'hola_app_test') then
        create role hola_app_test login password 'hola_app_test';
      end if;
    end $$;
    grant usage on schema public to hola_app_test;
    grant select, insert, update, delete on all tables in schema public to hola_app_test;
  `)
  const u = new URL(url)
  u.username = 'hola_app_test'
  u.password = 'hola_app_test'
  app = postgres(u.toString(), { max: 2, onnotice: () => {} })

  for (const org of ['a', 'b']) {
    const [o] = await admin`insert into organizations (name) values (${'Org ' + org}) returning id`
    ids[`org_${org}`] = o!.id
  }
  const orgA = ids.org_a!
  const [le] = await admin`insert into legal_entities (organization_id, legal_name) values (${orgA}, 'A Ltd') returning id`
  const [p] = await admin`insert into premises (organization_id, legal_entity_id, code, name, category)
    values (${orgA}, ${le!.id}, 'MLG', 'Malangali', 'Retail Pharmacy') returning id`
  const [loc] = await admin`insert into stock_locations (organization_id, premises_id, name, kind)
    values (${orgA}, ${p!.id}, 'Main store', 'Store') returning id`
  const [user] = await admin`insert into users (organization_id, full_name) values (${orgA}, 'Test user') returning id`
  const [prod] = await admin`insert into master_products (organization_id, generic_name, base_unit)
    values (${orgA}, 'Paracetamol 500mg', 'tablet') returning id`
  const [batch] = await admin`insert into stock_batches (organization_id, product_id, batch_number, expiry, unit_cost_tzs)
    values (${orgA}, ${prod!.id}, 'TEST-001', '2028-06-30', 200) returning id`
  Object.assign(ids, { location: loc!.id, user: user!.id, batch: batch!.id })
})

afterAll(async () => {
  await app?.end()
  await admin.end()
})

const move = (tx: postgres.TransactionSql, quantity: number, key: string) => tx`
  insert into inventory_movements (organization_id, movement_type, location_id, batch_id, quantity, reason,
    source_document_type, source_document_id, actor_user_id, idempotency_key, occurred_at)
  values (${ids.org_a!}, ${quantity > 0 ? 'purchase_receipt' : 'sale'}, ${ids.location!}, ${ids.batch!}, ${quantity},
    'test', 'test', ${key}, ${ids.user!}, ${key}, now())
  returning id`

describe('ledger', () => {
  it('projects movements into balances with no drift', async () => {
    await withTenant(app, ids.org_a!, async (tx) => {
      await move(tx, 100, 'grn-1')
      await move(tx, -30, 'sale-1')
    })
    const [bal] = await withTenant(app, ids.org_a!, (tx) => tx`select on_hand from stock_balances where batch_id = ${ids.batch!}`)
    expect(bal!.on_hand).toBe(70)
    const drift = await withTenant(app, ids.org_a!, (tx) => tx`select * from stock_balance_drift`)
    expect(drift).toHaveLength(0)
  })

  it('rejects UPDATE and DELETE on posted movements (AC-14)', async () => {
    await expect(withTenant(app, ids.org_a!, (tx) => tx`update inventory_movements set quantity = 1`)).rejects.toThrow(/append-only/)
    await expect(withTenant(app, ids.org_a!, (tx) => tx`delete from inventory_movements`)).rejects.toThrow(/append-only/)
  })

  it('posts the same business event only once (AC-18)', async () => {
    await expect(withTenant(app, ids.org_a!, (tx) => move(tx, -1, 'sale-1'))).rejects.toThrow(/duplicate key/)
  })
})

describe('tenant isolation (AC-01)', () => {
  it('organization B cannot read or write organization A data', async () => {
    const seen = await withTenant(app, ids.org_b!, (tx) => tx`select * from inventory_movements`)
    expect(seen).toHaveLength(0)
    await expect(withTenant(app, ids.org_b!, (tx) => move(tx, 5, 'cross-tenant'))).rejects.toThrow(/row-level security/)
  })
  it('a session with no organization sees nothing', async () => {
    const rows = await app`select * from premises`
    expect(rows).toHaveLength(0)
  })
})
