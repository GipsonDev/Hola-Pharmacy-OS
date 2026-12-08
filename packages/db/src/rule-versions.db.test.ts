/**
 * Database-level guarantees for regulatory rule versions (migration 0020, Phase 2 Step 2.2, AC-05, AC-06).
 * The API checks who may act (packages/rules ruleVersionMoves); these hold even if it skipped a check.
 * Needs a real Postgres: DATABASE_URL (migration owner), migrations applied.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { ensureApiLoginRole } from './roles.ts'
import { withTenant } from './index.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const owner = postgres(url, { max: 1, onnotice: () => {} })
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_ruledbtest'
apiUrl.password = 'hola_api_ruledbtest_pw'
let api: postgres.Sql
const ids: Record<string, string> = {}
let today = ''

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = postgres(apiUrl.toString(), { max: 1, onnotice: () => {} })
  const [d] = await owner`select app_business_day()::text as d`
  today = d!.d as string
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Rule db ' + org}) returning id`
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
const row = async (id: string) => (await owner`select * from regulatory_rule_versions where id = ${id}`)[0]!

async function newProduct(demo = false) {
  const [p] = await owner`insert into master_products (organization_id, generic_name, base_unit, created_by, demo)
    values (${ids.org_a!}, 'Demo amoxicillin', 'capsule', ${ids.owner_a!}, ${demo}) returning id`
  return p!.id as string
}
async function draft(productId: string, over: { from?: string; categories?: string[] } = {}) {
  return asA(async (t) => {
    const [r] = await t`insert into regulatory_rule_versions (organization_id, product_id, permitted_categories, prescription_required,
        source_reference, source_authority, source_checked_on, effective_from, created_by)
      values (${ids.org_a!}, ${productId}, ${over.categories ?? ['Retail Pharmacy']}::premises_category[], true,
        'Fictional demo — pharmacist to confirm', 'Fictional authority (demo)', ${today}, ${over.from ?? today}, ${ids.owner_a!}) returning id, version, status, demo`
    return r!
  })
}
const set = (id: string, to: string, by: Record<string, string> = {}) =>
  asA((t) => t`update regulatory_rule_versions set status = ${to}, submitted_by = ${by.submitted_by ?? null},
    approved_by = ${by.approved_by ?? null}, suspended_by = ${by.suspended_by ?? null} where id = ${id}`)
async function approve(id: string) {
  await set(id, 'Pending review', { submitted_by: ids.owner_a! })
  await set(id, 'Approved', { approved_by: ids.pharmacist_a! })
}

describe('rule versions in the database (migration 0020)', () => {
  it('numbers versions per product and starts each as Draft with server times', async () => {
    const p = await newProduct()
    const v1 = await draft(p)
    const v2 = await draft(p)
    expect([v1.version, v2.version, v1.status]).toEqual([1, 2, 'Draft'])
    await expect(asA((t) => t`insert into regulatory_rule_versions (organization_id, product_id, permitted_categories, prescription_required,
        source_reference, effective_from, created_by, status)
      values (${ids.org_a!}, ${p}, '{ADDO}', false, 'x', ${today}, ${ids.owner_a!}, 'Approved')`)).rejects.toThrow(/permission denied/)
  })

  it('moves only Draft → Pending review → Approved → Suspended (or back to Draft), naming who and stamping when', async () => {
    const r = await draft(await newProduct())
    await expect(set(r.id, 'Approved', { approved_by: ids.pharmacist_a! })).rejects.toThrow(/cannot move from Draft to Approved/)
    await expect(set(r.id, 'Pending review')).rejects.toThrow(/names who submitted/)
    await set(r.id, 'Pending review', { submitted_by: ids.owner_a! })
    expect(await row(r.id)).toMatchObject({ status: 'Pending review', submitted_by: ids.owner_a, submitted_at: expect.any(Date) })
    await set(r.id, 'Draft')
    expect(await row(r.id)).toMatchObject({ status: 'Draft', submitted_by: null })
    await approve(r.id)
    expect(await row(r.id)).toMatchObject({ status: 'Approved', approved_by: ids.pharmacist_a, approved_at: expect.any(Date), submitted_by: ids.owner_a })
    await set(r.id, 'Suspended', { suspended_by: ids.owner_a! })
    expect(await row(r.id)).toMatchObject({ status: 'Suspended', suspended_by: ids.owner_a, approved_by: ids.pharmacist_a })
    await expect(set(r.id, 'Approved', { approved_by: ids.pharmacist_a! })).rejects.toThrow(/suspended rule version cannot change/)
  })

  it('only a Draft changes; an approved version is fixed', async () => {
    const r = await draft(await newProduct())
    await asA((t) => t`update regulatory_rule_versions set prescription_required = false, permitted_categories = '{ADDO,Retail Pharmacy}' where id = ${r.id}`)
    expect((await row(r.id)).revision).toBe(2)
    await approve(r.id)
    await expect(asA((t) => t`update regulatory_rule_versions set permitted_categories = '{ADDO}' where id = ${r.id}`)).rejects.toThrow(/Only a draft/)
    await expect(asA((t) => t`update regulatory_rule_versions set effective_to = '2099-01-01' where id = ${r.id}`)).rejects.toThrow(/Only a draft/)
  })

  it('a version for review names its source authority and the day the source was checked (§3.4)', async () => {
    const r = await draft(await newProduct())
    await asA((t) => t`update regulatory_rule_versions set source_authority = null where id = ${r.id}`)
    await expect(set(r.id, 'Pending review', { submitted_by: ids.owner_a! })).rejects.toThrow(/names its source authority/)
  })

  it('an approval never takes effect in the past (history is never rewritten)', async () => {
    const r = await draft(await newProduct())
    await owner`update regulatory_rule_versions set effective_from = ${today}::date - 1 where id = ${r.id}`
    await set(r.id, 'Pending review', { submitted_by: ids.owner_a! })
    await expect(set(r.id, 'Approved', { approved_by: ids.pharmacist_a! })).rejects.toThrow(/today or later/)
  })

  it('a demo product’s version carries the demo label and is never approved', async () => {
    const r = await draft(await newProduct(true))
    expect(r.demo).toBe(true)
    await set(r.id, 'Pending review', { submitted_by: ids.owner_a! })
    await expect(set(r.id, 'Approved', { approved_by: ids.pharmacist_a! })).rejects.toThrow(/demo product.s rule version is never approved/)
  })

  it('refuses no premises type, the same type twice, an end before the start, and no source', async () => {
    const p = await newProduct()
    await expect(draft(p, { categories: [] })).rejects.toThrow(/regulatory_rule_versions_shape/)
    await expect(draft(p, { categories: ['ADDO', 'ADDO'] })).rejects.toThrow(/listed twice/)
    const r = await draft(p)
    await expect(asA((t) => t`update regulatory_rule_versions set effective_to = effective_from where id = ${r.id}`)).rejects.toThrow(/regulatory_rule_versions_shape/)
    await expect(asA((t) => t`update regulatory_rule_versions set source_reference = '  ' where id = ${r.id}`)).rejects.toThrow(/regulatory_rule_versions_shape/)
  })

  it('a version belongs to its product’s organization; another organization sees none; a withdrawn product gets no new version', async () => {
    const p = await newProduct()
    await draft(p)
    await expect(withTenant(api, ids.org_b!, (t) => t`insert into regulatory_rule_versions (organization_id, product_id, permitted_categories,
        prescription_required, source_reference, effective_from, created_by)
      values (${ids.org_b!}, ${p}, '{ADDO}', false, 'x', ${today}, ${ids.owner_b!})`)).rejects.toThrow(/another organization/)
    expect(await withTenant(api, ids.org_b!, (t) => t`select id from regulatory_rule_versions where product_id = ${p}`)).toHaveLength(0)
    await owner`update master_products set lifecycle = 'Withdrawn' where id = ${p}`
    await expect(draft(p)).rejects.toThrow(/withdrawn product gets no new rule version/)
  })

  it('versions are never deleted, and the version number, product and creator never change', async () => {
    const r = await draft(await newProduct())
    await expect(asA((t) => t`delete from regulatory_rule_versions where id = ${r.id}`)).rejects.toThrow(/permission denied/)
    await expect(owner`update regulatory_rule_versions set version = 9 where id = ${r.id}`).rejects.toThrow(/cannot change/)
  })
})
