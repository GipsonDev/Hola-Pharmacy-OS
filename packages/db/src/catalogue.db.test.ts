/**
 * Database-level guarantees for the catalogue (migration 0019, Phase 2 Step 2.1, AC-09). The API checks
 * who may act (packages/rules lifecycleMoves); these hold even if it skipped a check.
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
apiUrl.username = 'hola_api_cataloguedbtest'
apiUrl.password = 'hola_api_cataloguedbtest_pw'
let api: postgres.Sql
const ids: Record<string, string> = {}

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = postgres(apiUrl.toString(), { max: 1, onnotice: () => {} })
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Catalogue db ' + org}) returning id`
    ids[`org_${org}`] = o!.id
    for (const k of ['owner', 'pharmacist']) {
      const [u] = await owner`insert into users (organization_id, full_name) values (${o!.id}, ${k}) returning id`
      ids[`${k}_${org}`] = u!.id
    }
  }
})

afterAll(async () => {
  await api.end()
  await owner.end()
})

const asA = <T>(work: (tx: postgres.TransactionSql) => Promise<T>) => withTenant(api, ids.org_a!, work)
const product = async (id: string) => (await owner`select * from master_products where id = ${id}`)[0]!

/** A Draft product with Tablet / Strip / Box packs, made through the API role. */
async function newProduct(name = 'Demo paracetamol') {
  return asA(async (t) => {
    const [p] = await t`insert into master_products (organization_id, generic_name, strength, dosage_form, base_unit, created_by)
      values (${ids.org_a!}, ${name}, '500 mg', 'Tablet', 'tablet', ${ids.owner_a!}) returning id, product_number`
    const n = String(p!.product_number).padStart(6, '0')
    for (const [code, label, factor] of [['TAB', 'Tablet', 1], ['STRIP', 'Strip of 10', 10], ['BOX', 'Box of 10 strips', 100]] as const) {
      await t`insert into product_packs (organization_id, product_id, code, label, factor, internal_code)
        values (${ids.org_a!}, ${p!.id}, ${code}, ${label}, ${factor}, ${`P${n}-${code}`})`
    }
    return p!.id as string
  })
}
const move = (id: string, to: string, extra: Record<string, string> = {}) =>
  asA((t) => t`update master_products set lifecycle = ${to}, reviewed_by = ${extra.reviewed_by ?? null}, approved_by = ${extra.approved_by ?? null},
    suspended_by = ${extra.suspended_by ?? null}, suspended_as = ${extra.suspended_by ? 'Pharmacist' : null} where id = ${id}`)
async function toActive(id: string) {
  await move(id, 'Reviewed', { reviewed_by: ids.pharmacist_a! })
  await move(id, 'Approved', { approved_by: ids.pharmacist_a! })
  await move(id, 'Active')
}

describe('catalogue in the database (0019)', () => {
  it('the API creates only Draft products that name their creator, and never deletes products or packs', async () => {
    const id = await newProduct()
    expect(await product(id)).toMatchObject({ lifecycle: 'Draft', revision: 4, demo: false, created_by: ids.owner_a })
    await expect(asA((t) => t`insert into master_products (organization_id, generic_name, base_unit, created_by, lifecycle)
      values (${ids.org_a!}, 'X', 'tablet', ${ids.owner_a!}, 'Active')`)).rejects.toThrow(/permission denied/)
    await expect(asA((t) => t`insert into master_products (organization_id, generic_name, base_unit) values (${ids.org_a!}, 'X', 'tablet')`)).rejects.toThrow(/names its creator/)
    await expect(asA((t) => t`insert into master_products (organization_id, generic_name, base_unit, created_by)
      values (${ids.org_a!}, 'X', 'tablet', ${ids.owner_b!})`)).rejects.toThrow(/another organization/)
    await expect(asA((t) => t`update master_products set demo = true where id = ${id}`)).rejects.toThrow(/permission denied/)
    await expect(asA((t) => t`delete from product_packs where product_id = ${id}`)).rejects.toThrow(/permission denied/)
    await expect(asA((t) => t`delete from master_products where id = ${id}`)).rejects.toThrow(/permission denied/)
  })

  it('AC-09: pack factors are positive whole numbers (fractions are refused by the API, before the integer column)', async () => {
    const id = await newProduct()
    await expect(asA((t) => t`update product_packs set factor = 0 where product_id = ${id} and code = 'BOX'`)).rejects.toThrow(/factor_check|violates check/)
    await expect(asA((t) => t`update product_packs set factor = -10 where product_id = ${id} and code = 'BOX'`)).rejects.toThrow(/factor_check|violates check/)
    const [col] = await owner`select data_type from information_schema.columns where table_name = 'product_packs' and column_name = 'factor'`
    expect(col!.data_type).toBe('integer')
    const [box] = await owner`select factor from product_packs where product_id = ${id} and code = 'BOX'`
    expect(box!.factor).toBe(100)
  })

  it('only allowed lifecycle moves; reviewer, approver and their times are set by the move', async () => {
    const id = await newProduct()
    await expect(move(id, 'Approved', { approved_by: ids.pharmacist_a! })).rejects.toThrow(/cannot move from Draft to Approved/)
    await expect(move(id, 'Reviewed')).rejects.toThrow(/names its reviewer/)
    await move(id, 'Reviewed', { reviewed_by: ids.pharmacist_a! })
    expect(await product(id)).toMatchObject({ lifecycle: 'Reviewed', reviewed_by: ids.pharmacist_a })
    expect((await product(id)).reviewed_at).toBeInstanceOf(Date)
    // A reviewer cannot be rewritten without a review.
    await asA((t) => t`update master_products set reviewed_by = ${ids.owner_a!} where id = ${id}`)
    expect((await product(id)).reviewed_by).toBe(ids.pharmacist_a)
    await expect(move(id, 'Approved', { approved_by: ids.pharmacist_b! })).rejects.toThrow(/another organization/)
    await move(id, 'Approved', { approved_by: ids.pharmacist_a! })
    await move(id, 'Active')
    await expect(move(id, 'Suspended')).rejects.toThrow(/names who suspended/)
    await move(id, 'Suspended', { suspended_by: ids.pharmacist_a! })
    expect(await product(id)).toMatchObject({ lifecycle: 'Suspended', suspended_by: ids.pharmacist_a, approved_by: ids.pharmacist_a })
    await move(id, 'Active')
    expect(await product(id)).toMatchObject({ lifecycle: 'Active', suspended_by: null })
    await move(id, 'Withdrawn')
    await expect(move(id, 'Active')).rejects.toThrow(/withdrawn product cannot change/)
    await expect(asA((t) => t`update product_packs set label = 'Box' where product_id = ${id} and code = 'BOX'`)).rejects.toThrow(/withdrawn/)
  })

  it('from Approved on, clinical details and pack factors are frozen; other details and GTINs still change', async () => {
    const id = await newProduct()
    await toActive(id)
    await expect(asA((t) => t`update master_products set strength = '1 g' where id = ${id}`)).rejects.toThrow(/clinical details are frozen/)
    await expect(asA((t) => t`update master_products set base_unit = 'capsule' where id = ${id}`)).rejects.toThrow(/clinical details are frozen/)
    for (const set of [t => t`update master_products set registration_reference = 'TMDA/DEMO/2' where id = ${id}`, t => t`update master_products set manufacturer = 'Other Ltd' where id = ${id}`, t => t`update master_products set category = 'Cosmetic' where id = ${id}`] as Array<(t: postgres.TransactionSql) => Promise<unknown>>) {
      await expect(asA(set)).rejects.toThrow(/clinical details are frozen/)
    }
    await expect(asA((t) => t`update product_packs set factor = 50 where product_id = ${id} and code = 'BOX'`)).rejects.toThrow(/factors are frozen/)
    await asA((t) => t`update master_products set brand_name = 'Demo brand', storage = 'Below 25 °C' where id = ${id}`)
    await asA((t) => t`update product_packs set gtin = '4006381333931', label = 'Box' where product_id = ${id} and code = 'BOX'`)
    // Retire and replace: the code is free again once the old pack is retired.
    await asA((t) => t`update product_packs set retired_on = current_date where product_id = ${id} and code = 'BOX'`)
    const [p] = await owner`select product_number from master_products where id = ${id}`
    await asA((t) => t`insert into product_packs (organization_id, product_id, code, label, factor, internal_code)
      values (${ids.org_a!}, ${id}, 'BOX', 'Box of 5 strips', 50, ${`P${String(p!.product_number).padStart(6, '0')}-BOX-2`})`)
    await expect(asA((t) => t`update product_packs set label = 'x' where product_id = ${id} and code = 'BOX' and factor = 100`)).rejects.toThrow(/retired pack cannot change/)
  })

  it('any edit to a Reviewed product or its packs sends it back to Draft; every change moves the revision on', async () => {
    const id = await newProduct()
    await move(id, 'Reviewed', { reviewed_by: ids.pharmacist_a! })
    const r1 = (await product(id)).revision as number
    await asA((t) => t`update master_products set storage = 'Below 30 °C' where id = ${id}`)
    expect(await product(id)).toMatchObject({ lifecycle: 'Draft', reviewed_by: null, revision: r1 + 1 })
    await move(id, 'Reviewed', { reviewed_by: ids.pharmacist_a! })
    await asA((t) => t`update master_products set strength = '1 g' where id = ${id}`)
    expect(await product(id)).toMatchObject({ lifecycle: 'Draft', reviewed_by: null })

    await move(id, 'Reviewed', { reviewed_by: ids.pharmacist_a! })
    await asA((t) => t`update product_packs set factor = 200 where product_id = ${id} and code = 'BOX'`)
    expect((await product(id)).lifecycle).toBe('Draft')

    await move(id, 'Reviewed', { reviewed_by: ids.pharmacist_a! })
    await asA((t) => t`update product_packs set gtin = '96385074' where product_id = ${id} and code = 'TAB'`)
    expect((await product(id)).lifecycle).toBe('Draft')
  })

  it('a demo product is never approved or sold', async () => {
    const [p] = await owner`insert into master_products (organization_id, generic_name, base_unit, created_by, demo)
      values (${ids.org_a!}, 'Demo only', 'tablet', ${ids.owner_a!}, true) returning id`
    await move(p!.id, 'Reviewed', { reviewed_by: ids.pharmacist_a! })
    await expect(move(p!.id, 'Approved', { approved_by: ids.pharmacist_a! })).rejects.toThrow(/demo product is never approved/)
  })

  it('GTINs are digits as supplied and identify one pack in use; internal codes never look like GTINs', async () => {
    const a = await newProduct('GTIN a')
    const b = await newProduct('GTIN b')
    await expect(asA((t) => t`update product_packs set gtin = ' 4006381333931' where product_id = ${a} and code = 'BOX'`)).rejects.toThrow(/product_packs_shape/)
    await asA((t) => t`update product_packs set gtin = '10614141000415' where product_id = ${a} and code = 'BOX'`)
    await expect(asA((t) => t`update product_packs set gtin = '10614141000415' where product_id = ${b} and code = 'BOX'`)).rejects.toThrow(/product_packs_gtin_in_use/)
    const [g] = await owner`select gtin from product_packs where product_id = ${a} and code = 'BOX'`
    expect(g!.gtin).toBe('10614141000415')
    await expect(asA((t) => t`insert into product_packs (organization_id, product_id, code, label, factor, internal_code)
      values (${ids.org_a!}, ${a}, 'CASE', 'Case', 1000, '4006381333931')`)).rejects.toThrow(/product_packs_shape/)
    await expect(asA((t) => t`update product_packs set internal_code = 'P999999-BOX' where product_id = ${a} and code = 'BOX'`)).rejects.toThrow(/permission denied/)
  })

  it('AC-01: another organization sees none of it and cannot attach packs to it', async () => {
    const id = await newProduct('Tenant check')
    const seen = await withTenant(api, ids.org_b!, (t) => t`select id from master_products where id = ${id}`)
    expect(seen).toHaveLength(0)
    await expect(withTenant(api, ids.org_b!, (t) => t`insert into product_packs (organization_id, product_id, code, label, factor, internal_code)
      values (${ids.org_b!}, ${id}, 'X', 'X', 1, ${'P' + randomUUID().replace(/\D/g, '').slice(0, 6).padEnd(6, '0') + '-X'})`)).rejects.toThrow(/another organization/)
  })
})
