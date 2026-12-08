/**
 * Database-level guarantees for premises assortment, prices and tax codes (migration 0021, Phase 2 Step 2.3).
 * The API checks who may act (packages/rules canManageAssortment, canManagePrices, canSetTaxCode); these hold
 * even if it skipped a check. Needs a real Postgres: DATABASE_URL (migration owner), migrations applied.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { ensureApiLoginRole } from './roles.ts'
import { withTenant } from './index.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const owner = postgres(url, { max: 1, onnotice: () => {} })
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_pricedbtest'
apiUrl.password = 'hola_api_pricedbtest_pw'
let api: postgres.Sql
const ids: Record<string, string> = {}
let today = ''
let tomorrow = ''
let yesterday = ''

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = postgres(apiUrl.toString(), { max: 1, onnotice: () => {} })
  const [d] = await owner`select app_business_day()::text as d, (app_business_day() + 1)::text as t, (app_business_day() - 1)::text as y`
  today = d!.d as string
  tomorrow = d!.t as string
  yesterday = d!.y as string
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Price db ' + org}) returning id`
    ids[`org_${org}`] = o!.id
    const [u] = await owner`insert into users (organization_id, full_name) values (${o!.id}, 'owner') returning id`
    ids[`user_${org}`] = u!.id
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'PR' + org}, 'Branch', 'Retail Pharmacy') returning id`
    ids[`premises_${org}`] = p!.id
    const [m] = await owner`insert into master_products (organization_id, generic_name, base_unit, created_by)
      values (${o!.id}, 'Demo paracetamol', 'tablet', ${u!.id}) returning id`
    ids[`product_${org}`] = m!.id
    const [k] = await owner`insert into product_packs (organization_id, product_id, code, label, factor, internal_code)
      values (${o!.id}, ${m!.id}, 'BOX', 'Box', 100, 'P000001-BOX') returning id`
    ids[`pack_${org}`] = k!.id
  }
})

afterAll(async () => {
  await api.end()
  await owner.end()
})

const asA = <T>(work: (tx: postgres.TransactionSql) => Promise<T>) => withTenant(api, ids.org_a!, work)

async function price(over: { premisesId?: string | null; packId?: string; price?: number | null; follows?: boolean; from?: string } = {}) {
  return asA(async (t) => {
    const [r] = await t`insert into price_entries (organization_id, premises_id, pack_id, price_tzs, follows_organization, effective_from, created_by)
      values (${ids.org_a!}, ${over.premisesId === undefined ? null : over.premisesId}, ${over.packId ?? ids.pack_a!},
        ${over.price === undefined ? 10000 : over.price}, ${over.follows ?? false}, ${over.from ?? today}, ${ids.user_a!})
      returning id, product_id, status, created_at`
    return r!
  })
}

describe('tax codes (migration 0021, ADR 0008)', () => {
  it('a new medicine gets the provisional code D, other goods A; confirming names who, at server time', async () => {
    const [m] = await owner`insert into master_products (organization_id, generic_name, base_unit, created_by, category)
      values (${ids.org_a!}, 'Demo sunscreen', 'tube', ${ids.user_a!}, 'Cosmetic') returning id, tax_code, tax_code_confirmed_at`
    expect(m).toMatchObject({ tax_code: 'A', tax_code_confirmed_at: null })
    const [med] = await owner`select tax_code from master_products where id = ${ids.product_a!}`
    expect(med!.tax_code).toBe('D')
    await asA((t) => t`update master_products set tax_code = 'E', tax_code_confirmed_by = ${ids.user_a!} where id = ${m!.id}`)
    const [after] = await owner`select tax_code, tax_code_confirmed_by, tax_code_confirmed_at from master_products where id = ${m!.id}`
    expect(after).toMatchObject({ tax_code: 'E', tax_code_confirmed_by: ids.user_a })
    expect(after!.tax_code_confirmed_at).not.toBeNull()
    // A new code is not credited to the previous confirmer: provisional until confirmed again.
    await owner`update master_products set tax_code = 'C' where id = ${m!.id}`
    const changed = await owner`select tax_code_confirmed_by, tax_code_confirmed_at from master_products where id = ${m!.id}`
    expect(changed[0]).toMatchObject({ tax_code_confirmed_by: null, tax_code_confirmed_at: null })
  })

  it('refuses an unknown code and a confirmer from another organization', async () => {
    await expect(asA((t) => t`update master_products set tax_code = 'Z' where id = ${ids.product_a!}`)).rejects.toThrow()
    await expect(asA((t) => t`update master_products set tax_code_confirmed_by = ${ids.user_b!} where id = ${ids.product_a!}`)).rejects.toThrow(/another organization/)
  })
})

describe('premises assortment (migration 0021)', () => {
  it('one row per premises and product, with ordered whole levels; changes name who made them', async () => {
    const [r] = await asA((t) => t`insert into premises_assortments (organization_id, premises_id, product_id, min_qty, reorder_point, max_qty, created_by)
      values (${ids.org_a!}, ${ids.premises_a!}, ${ids.product_a!}, 10, 20, 100, ${ids.user_a!}) returning id, revision, active`)
    expect(r).toMatchObject({ revision: 1, active: true })
    await expect(asA((t) => t`insert into premises_assortments (organization_id, premises_id, product_id, created_by)
      values (${ids.org_a!}, ${ids.premises_a!}, ${ids.product_a!}, ${ids.user_a!})`)).rejects.toThrow(/duplicate key/)
    await expect(asA((t) => t`update premises_assortments set reorder_point = 100, updated_by = ${ids.user_a!} where id = ${r!.id}`)).rejects.toThrow(/check constraint/)
    await expect(asA((t) => t`update premises_assortments set active = false where id = ${r!.id}`)).rejects.toThrow(/names who made it/)
    await asA((t) => t`update premises_assortments set active = false, updated_by = ${ids.user_a!} where id = ${r!.id}`)
    const [after] = await owner`select active, revision from premises_assortments where id = ${r!.id}`
    expect(after).toMatchObject({ active: false, revision: 2 })
    await expect(asA((t) => t`delete from premises_assortments where id = ${r!.id}`)).rejects.toThrow(/permission denied/)
    await expect(owner`delete from premises_assortments where id = ${r!.id}`).rejects.toThrow(/append-only/)
  })

  it('refuses a premises or product of another organization, and a withdrawn product', async () => {
    await expect(asA((t) => t`insert into premises_assortments (organization_id, premises_id, product_id, created_by)
      values (${ids.org_a!}, ${ids.premises_b!}, ${ids.product_a!}, ${ids.user_a!})`)).rejects.toThrow(/another organization/)
    await expect(asA((t) => t`insert into premises_assortments (organization_id, premises_id, product_id, created_by)
      values (${ids.org_a!}, ${ids.premises_a!}, ${ids.product_b!}, ${ids.user_a!})`)).rejects.toThrow(/another organization/)
    const [w] = await owner`insert into master_products (organization_id, generic_name, base_unit, created_by)
      values (${ids.org_a!}, 'Demo withdrawn', 'tablet', ${ids.user_a!}) returning id`
    await owner`update master_products set lifecycle = 'Withdrawn' where id = ${w!.id}`
    await expect(asA((t) => t`insert into premises_assortments (organization_id, premises_id, product_id, created_by)
      values (${ids.org_a!}, ${ids.premises_a!}, ${w!.id}, ${ids.user_a!})`)).rejects.toThrow(/withdrawn/)
  })

  it('another organization cannot read the rows (tenant isolation, AC-01)', async () => {
    const rows = await withTenant(api, ids.org_b!, (t) => t`select id from premises_assortments where premises_id = ${ids.premises_a!}`)
    expect(rows).toHaveLength(0)
  })
})

describe('price entries (migration 0021)', () => {
  it('stores whole TZS from today on, takes its product from the pack, and never changes', async () => {
    const e = await price({ price: 12500 })
    expect(e).toMatchObject({ product_id: ids.product_a, status: 'Active' })
    await expect(asA((t) => t`update price_entries set price_tzs = 1 where id = ${e.id}`)).rejects.toThrow(/permission denied/)
    await expect(owner`update price_entries set price_tzs = 1 where id = ${e.id}`).rejects.toThrow(/never changes/)
    await expect(asA((t) => t`delete from price_entries where id = ${e.id}`)).rejects.toThrow(/permission denied/)
    await expect(owner`delete from price_entries where id = ${e.id}`).rejects.toThrow(/append-only/)
    await expect(owner`truncate price_entries`).rejects.toThrow(/append-only/)
  })

  it('refuses back-dated, zero and too high prices', async () => {
    await expect(price({ from: yesterday })).rejects.toThrow(/today or later/)
    await expect(price({ price: 0 })).rejects.toThrow(/check constraint/)
    await expect(price({ price: 1_000_000_001 })).rejects.toThrow(/check constraint/)
    // Fractions never reach the column: a numeric parameter is rounded by the cast, so the API refuses them
    // first (zod int, packages/rules priceProblems), as tested there.
  })

  it('only a premises entry follows the organization price, and then it carries no amount', async () => {
    await expect(price({ follows: true, price: null })).rejects.toThrow(/check constraint/)
    await expect(price({ premisesId: ids.premises_a!, follows: true, price: 500 })).rejects.toThrow(/check constraint/)
    const back = await price({ premisesId: ids.premises_a!, follows: true, price: null })
    expect(back.status).toBe('Active')
  })

  it('refuses a pack or premises of another organization, and a retired pack', async () => {
    await expect(price({ packId: ids.pack_b! })).rejects.toThrow(/another organization/)
    await expect(price({ premisesId: ids.premises_b! })).rejects.toThrow(/another organization/)
    const [k] = await owner`insert into product_packs (organization_id, product_id, code, label, factor, internal_code)
      values (${ids.org_a!}, ${ids.product_a!}, 'STRIP', 'Strip', 10, 'P000001-STRIP') returning id`
    await owner`update product_packs set retired_on = current_date where id = ${k!.id}`
    await expect(price({ packId: k!.id })).rejects.toThrow(/retired pack/)
  })

  it('cancels only an entry that has not started, naming who; the time is the server\'s', async () => {
    const started = await price({ from: today })
    await expect(asA((t) => t`update price_entries set status = 'Cancelled', cancelled_by = ${ids.user_a!} where id = ${started.id}`)).rejects.toThrow(/has started/)
    const future = await price({ from: tomorrow })
    await expect(asA((t) => t`update price_entries set status = 'Cancelled' where id = ${future.id}`)).rejects.toThrow(/names who cancelled/)
    await asA((t) => t`update price_entries set status = 'Cancelled', cancelled_by = ${ids.user_a!} where id = ${future.id}`)
    const [r] = await owner`select status, cancelled_at from price_entries where id = ${future.id}`
    expect(r!.status).toBe('Cancelled')
    expect(r!.cancelled_at).not.toBeNull()
    await expect(asA((t) => t`update price_entries set status = 'Active', cancelled_by = null where id = ${future.id}`)).rejects.toThrow(/only be cancelled|check constraint/)
  })

  it('another organization cannot read the prices (tenant isolation, AC-01)', async () => {
    const rows = await withTenant(api, ids.org_b!, (t) => t`select id from price_entries where pack_id = ${ids.pack_a!}`)
    expect(rows).toHaveLength(0)
  })
})
