/**
 * Premises assortment, prices and tax codes against a real Postgres, API as the non-superuser role (Phase 2
 * Step 2.3; V2.1 §3; decided 8 Dec 2026): the Owner anywhere and a General Manager at their own premises manage
 * assortment and premises prices; organization prices and tax codes are the Owner's; prices are whole TZS per
 * pack from today on; a product not in a premises' assortment is never sold there.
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
apiUrl.username = 'hola_api_pricetest'
apiUrl.password = 'hola_api_pricetest_pw'
let api: ReturnType<typeof createDb>['client']
let app: ReturnType<typeof buildApp>
const ids: Record<string, string> = {}
const { call, session } = client(() => app, ORIGIN)
const jars: Record<string, Jar> = {}
let today = ''
let tomorrow = ''
let yesterday = ''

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
  const [d] = await owner`select app_business_day()::text as d, (app_business_day() + 1)::text as t, (app_business_day() - 1)::text as y`
  today = d!.d as string
  tomorrow = d!.t as string
  yesterday = d!.y as string
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name, login_code) values (${'Prices ' + org}, ${'p' + org + run}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    ids[`org_${org}`] = o!.id
    for (const k of ['one', 'two']) {
      const [pr] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
        values (${o!.id}, ${le!.id}, ${'Q' + k.toUpperCase().slice(0, 1) + org.toUpperCase() + run}, ${k + ' ' + org}, 'Retail Pharmacy') returning id`
      ids[`${k}_${org}`] = pr!.id
    }
  }
  const people: Array<[string, 'a' | 'b', string, boolean]> = [
    ['owner_a', 'a', 'Owner', true],
    ['gm_a', 'a', 'General Manager', true],
    ['pharm_a', 'a', 'Superintendent / PIC', true],
    ['cash_a', 'a', 'Cashier', false],
    ['owner_b', 'b', 'Owner', true],
  ]
  const identity = app.identity!
  for (const [k, org, role, mfa] of people) {
    const orgId = ids[`org_${org}`]!
    const [u] = await owner`insert into users (organization_id, full_name) values (${orgId}, ${k}) returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id)
      values (${orgId}, ${u!.id}, ${role}, ${role === 'Owner' ? null : ids[`one_${org}`]!})`
    ids[`user_${k}`] = u!.id
    const r = await createStaffLogin(
      { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false },
      { organizationId: orgId, userId: u!.id, staffNumber: k.replace(/_/g, '-'), name: k, password: PW },
    )
    jars[k] = await session(r.login, mfa)
  }
  // pharm_a holds a verified Pharmacist credential, so they can approve products and rule versions (demo data).
  const doc = randomUUID()
  await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${doc}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${ids.org_a! + '/' + doc}, ${ids.user_pharm_a!})`
  await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
    values (${ids.org_a!}, ${ids.user_pharm_a!}, ${ids.one_a!}, 'Pharmacist', 'DEMO-PH-P', 'Fictional council (demo)', 'Verified', '2030-12-31', ${doc}, ${ids.user_owner_a!})`
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

const C = '/v1/catalogue'
type Err = { error: { code: string } }
type Pack = { id: string; code: string }
type Product = { id: string; revision: number; taxCode: string; taxCodeConfirmedBy: string | null; taxCodeConfirmedAt: string | null; packs: Pack[]; allowed: { setTaxCode: boolean } }
type Row = { productId: string; warning: string | null; active: boolean; revision: number; minQty: number | null; reorderPoint: number | null; maxQty: number | null }
const code = (r: { json: () => unknown }) => (r.json() as Err).error.code

/** A Draft product (Owner) with Tablet and Box packs; optionally made Active with an approved rule version for retail. */
async function product(opts: { active?: boolean; category?: string } = {}): Promise<Product> {
  const res = await call('POST', `${C}/products`, {
    jar: jars.owner_a!,
    body: {
      genericName: `Demo ibuprofen ${run} ${randomBytes(2).toString('hex')}`,
      category: opts.category ?? 'Medicine',
      baseUnit: 'tablet',
      packs: [
        { code: 'TAB', label: 'Tablet', factor: 1 },
        { code: 'BOX', label: 'Box', factor: 20 },
      ],
    },
  })
  const p = res.json() as Product
  if (opts.active) {
    for (const [who, to] of [['pharm_a', 'Reviewed'], ['pharm_a', 'Approved'], ['owner_a', 'Active']] as const) {
      const { revision } = (await call('GET', `${C}/products/${p.id}`, { jar: jars.owner_a! })).json() as Product
      expect((await call('POST', `${C}/products/${p.id}/lifecycle`, { jar: jars[who]!, body: { to, revision } })).statusCode).toBe(200)
    }
    const v = (
      await call('POST', `${C}/products/${p.id}/rule-versions`, {
        jar: jars.owner_a!,
        body: {
          permittedCategories: ['Retail Pharmacy'],
          prescriptionRequired: false,
          controlled: false,
          sourceReference: 'Fictional demo — pharmacist to confirm',
          sourceAuthority: 'Fictional authority (demo)',
          sourceCheckedOn: today,
          effectiveFrom: today,
          effectiveTo: null,
        },
      })
    ).json() as { id: string; revision: number }
    const sub = (await call('POST', `${C}/products/${p.id}/rule-versions/${v.id}/status`, { jar: jars.owner_a!, body: { to: 'Pending review', revision: v.revision } })).json() as { revision: number }
    expect((await call('POST', `${C}/products/${p.id}/rule-versions/${v.id}/status`, { jar: jars.pharm_a!, body: { to: 'Approved', revision: sub.revision } })).statusCode).toBe(200)
  }
  return (await call('GET', `${C}/products/${p.id}`, { jar: jars.owner_a! })).json() as Product
}
const pack = (p: Product, c: string) => p.packs.find((k) => k.code === c)!.id
const addRow = (who: string, premises: string, productId: string, levels: object = {}) =>
  call('POST', `${C}/premises/${ids[premises]!}/assortment`, { jar: jars[who]!, body: { productId, ...levels } })
const setPrice = (who: string, productId: string, body: object) => call('POST', `${C}/products/${productId}/prices`, { jar: jars[who]!, body: { effectiveFrom: today, ...body } })
const eligibility = async (productId: string, premises: string, who = 'owner_a') =>
  (await call('GET', `${C}/eligibility?productId=${productId}&premisesId=${ids[premises]!}`, { jar: jars[who]! })).json() as {
    status: string
    inAssortment: boolean
    prices: Array<{ code: string; priceTzs: number | null; source: string | null; priced: boolean }>
  }

describe('tax codes (ADR 0008)', () => {
  it('a medicine starts as provisional D, other goods A; only the Owner changes or confirms a code, naming the revision seen', async () => {
    const med = await product()
    expect(med).toMatchObject({ taxCode: 'D', taxCodeConfirmedBy: null, allowed: { setTaxCode: true } })
    expect((await product({ category: 'Cosmetic' })).taxCode).toBe('A')
    const gmView = (await call('GET', `${C}/products/${med.id}`, { jar: jars.gm_a! })).json() as Product
    expect(gmView.allowed.setTaxCode).toBe(false)
    expect(code(await call('POST', `${C}/products/${med.id}/tax-code`, { jar: jars.gm_a!, body: { taxCode: 'A', confirmed: true, revision: med.revision } }))).toBe('not_permitted')
    expect(code(await call('POST', `${C}/products/${med.id}/tax-code`, { jar: jars.owner_a!, body: { taxCode: 'A', confirmed: true, revision: med.revision - 1 } }))).toBe('product_changed')
    const confirmed = (await call('POST', `${C}/products/${med.id}/tax-code`, { jar: jars.owner_a!, body: { taxCode: 'D', confirmed: true, revision: med.revision } })).json() as Product
    expect(confirmed).toMatchObject({ taxCode: 'D', taxCodeConfirmedBy: ids.user_owner_a })
    expect(confirmed.taxCodeConfirmedAt).not.toBeNull()
    const back = (await call('POST', `${C}/products/${med.id}/tax-code`, { jar: jars.owner_a!, body: { taxCode: 'A', confirmed: false, revision: confirmed.revision } })).json() as Product
    expect(back).toMatchObject({ taxCode: 'A', taxCodeConfirmedBy: null, taxCodeConfirmedAt: null })
    expect((await call('POST', `${C}/products/${med.id}/tax-code`, { jar: jars.owner_a!, body: { taxCode: 'Z', confirmed: false, revision: back.revision } })).statusCode).toBe(400)
  })
})

describe('premises assortment (spec §6.2)', () => {
  it('the Owner anywhere and a General Manager at their own premises add products; others cannot', async () => {
    const p = await product()
    expect((await addRow('gm_a', 'one_a', p.id, { minQty: 10, reorderPoint: 20, maxQty: 200 })).statusCode).toBe(201)
    expect(code(await addRow('gm_a', 'two_a', p.id))).toBe('not_permitted')
    expect(code(await addRow('pharm_a', 'one_a', p.id))).toBe('not_permitted')
    expect(code(await addRow('cash_a', 'one_a', p.id))).toBe('not_permitted')
    expect((await addRow('owner_a', 'two_a', p.id)).statusCode).toBe(201)
    expect(code(await addRow('owner_a', 'two_a', p.id))).toBe('assortment_exists')
    expect(code(await addRow('owner_b', 'one_a', p.id))).toBe('premises_not_found')
  })

  it('stock levels are whole and ordered; changes name the revision seen; a product is stopped, never deleted', async () => {
    const p = await product()
    expect(code(await addRow('owner_a', 'one_a', p.id, { minQty: 30, reorderPoint: 20, maxQty: 200 }))).toBe('assortment_levels_order')
    expect(code(await addRow('owner_a', 'one_a', p.id, { minQty: 2.5 }))).toBe('assortment_level_not_whole')
    const row = (await addRow('owner_a', 'one_a', p.id, { reorderPoint: 20, maxQty: 200 })).json() as Row
    // A range may be set up before a rule version is approved: allowed, with a warning (compliance review).
    expect(row.warning).toBe('range_no_rule_version')
    const path = `${C}/premises/${ids.one_a!}/assortment/${p.id}`
    expect(code(await call('PATCH', path, { jar: jars.gm_a!, body: { active: false, revision: row.revision + 1 } }))).toBe('assortment_changed')
    const off = (await call('PATCH', path, { jar: jars.gm_a!, body: { active: false, revision: row.revision } })).json() as Row
    expect(off).toMatchObject({ active: false, reorderPoint: 20, maxQty: 200, revision: row.revision + 1 })
    const list = (await call('GET', `${C}/premises/${ids.one_a!}/assortment`, { jar: jars.cash_a! })).json() as { rows: Row[]; allowed: { manage: boolean } }
    expect(list.allowed.manage).toBe(false)
    expect(list.rows.find((r) => r.productId === p.id)).toMatchObject({ active: false })
    expect((await call('GET', `${C}/premises/${ids.two_a!}/assortment`, { jar: jars.cash_a! })).statusCode).toBe(403)
    expect((await call('GET', `${C}/premises/${ids.one_a!}/assortment`, { jar: jars.owner_b! })).statusCode).toBe(404)
  })
})

describe('prices: whole TZS per pack, by date and premises (V2.1 §3)', () => {
  it('a product not in a premises\' assortment cannot be sold there; each pack needs its own price', async () => {
    const p = await product({ active: true })
    expect(await eligibility(p.id, 'one_a')).toMatchObject({ status: 'notInAssortment', inAssortment: false })
    expect(((await addRow('owner_a', 'one_a', p.id)).json() as Row).warning).toBeNull()
    const e = await eligibility(p.id, 'one_a')
    expect(e).toMatchObject({ status: 'eligible', inAssortment: true })
    expect(e.prices.map((k) => [k.code, k.priceTzs, k.priced])).toEqual([['BOX', null, false], ['TAB', null, false]])
    await setPrice('owner_a', p.id, { packId: pack(p, 'BOX'), premisesId: null, priceTzs: 20_000 })
    expect((await eligibility(p.id, 'one_a')).prices.map((k) => [k.code, k.priceTzs])).toEqual([['BOX', 20_000], ['TAB', null]])
  })

  it('the organization price applies everywhere; a premises price overrides it there until the premises goes back', async () => {
    const p = await product({ active: true })
    await addRow('owner_a', 'one_a', p.id)
    await addRow('owner_a', 'two_a', p.id)
    const box = pack(p, 'BOX')
    expect((await setPrice('owner_a', p.id, { packId: box, premisesId: null, priceTzs: 20_000 })).statusCode).toBe(201)
    expect(code(await setPrice('gm_a', p.id, { packId: box, premisesId: null, priceTzs: 1 }))).toBe('not_permitted')
    expect((await setPrice('gm_a', p.id, { packId: box, premisesId: ids.one_a!, priceTzs: 18_500, reason: 'Local competition (demo)' })).statusCode).toBe(201)
    expect(code(await setPrice('gm_a', p.id, { packId: box, premisesId: ids.two_a!, priceTzs: 1 }))).toBe('not_permitted')
    expect((await eligibility(p.id, 'one_a')).prices[0]).toMatchObject({ code: 'BOX', priceTzs: 18_500, source: 'premises' })
    expect((await eligibility(p.id, 'two_a')).prices[0]).toMatchObject({ code: 'BOX', priceTzs: 20_000, source: 'organization' })
    // A same-day correction: the newer entry wins.
    await setPrice('gm_a', p.id, { packId: box, premisesId: ids.one_a!, priceTzs: 18_000 })
    expect((await eligibility(p.id, 'one_a')).prices[0]!.priceTzs).toBe(18_000)
    // Back to the organization price.
    expect(code(await setPrice('gm_a', p.id, { packId: box, premisesId: null, priceTzs: null, followsOrganization: true }))).toBe('not_permitted')
    expect((await setPrice('gm_a', p.id, { packId: box, premisesId: ids.one_a!, priceTzs: null, followsOrganization: true })).statusCode).toBe(201)
    expect((await eligibility(p.id, 'one_a')).prices[0]).toMatchObject({ priceTzs: 20_000, source: 'organization' })
  })

  it('refuses fractional TZS, zero, back-dated prices, retired packs and packs of another product', async () => {
    const p = await product()
    const other = await product()
    const tab = pack(p, 'TAB')
    expect(code(await setPrice('owner_a', p.id, { packId: tab, premisesId: null, priceTzs: 2500.5 }))).toBe('price_not_whole')
    expect(code(await setPrice('owner_a', p.id, { packId: tab, premisesId: null, priceTzs: 0 }))).toBe('price_not_positive')
    expect(code(await setPrice('owner_a', p.id, { packId: tab, premisesId: null, priceTzs: 500, effectiveFrom: yesterday }))).toBe('price_effective_from_past')
    expect(code(await setPrice('owner_a', p.id, { packId: pack(other, 'TAB'), premisesId: null, priceTzs: 500 }))).toBe('pack_not_found')
    expect(code(await setPrice('owner_a', p.id, { packId: tab, premisesId: null, priceTzs: '500' }))).toBe('invalid_body')
    await call('POST', `${C}/products/${p.id}/packs/${pack(p, 'BOX')}/retire`, { jar: jars.owner_a!, body: { reason: 'Supplier stopped the box (demo)' } })
    expect(code(await setPrice('owner_a', p.id, { packId: pack(p, 'BOX'), premisesId: null, priceTzs: 500 }))).toBe('pack_retired')
  })

  it('a price that has not started can be cancelled; one that has started cannot', async () => {
    const p = await product()
    const tab = pack(p, 'TAB')
    const now = (await setPrice('owner_a', p.id, { packId: tab, premisesId: null, priceTzs: 500 })).json() as { id: string }
    const later = (await setPrice('owner_a', p.id, { packId: tab, premisesId: null, priceTzs: 600, effectiveFrom: tomorrow })).json() as { id: string }
    expect(code(await call('POST', `${C}/products/${p.id}/prices/${now.id}/cancel`, { jar: jars.owner_a!, body: {} }))).toBe('price_started')
    expect(code(await call('POST', `${C}/products/${p.id}/prices/${later.id}/cancel`, { jar: jars.gm_a!, body: {} }))).toBe('not_permitted')
    expect((await call('POST', `${C}/products/${p.id}/prices/${later.id}/cancel`, { jar: jars.owner_a!, body: {} })).json()).toMatchObject({ status: 'Cancelled', cancelledBy: ids.user_owner_a })
    const list = (await call('GET', `${C}/products/${p.id}/prices`, { jar: jars.cash_a! })).json() as { entries: Array<{ id: string; status: string }>; allowed: { organization: boolean } }
    expect(list.allowed.organization).toBe(false)
    expect(list.entries.map((e) => e.status).sort()).toEqual(['Active', 'Cancelled'])
  })

  it('staff see the prices of their own premises and the organization, not other premises\' prices', async () => {
    const p = await product()
    const tab = pack(p, 'TAB')
    await setPrice('owner_a', p.id, { packId: tab, premisesId: ids.two_a!, priceTzs: 450 })
    await setPrice('owner_a', p.id, { packId: tab, premisesId: null, priceTzs: 500 })
    const cashier = (await call('GET', `${C}/products/${p.id}/prices`, { jar: jars.cash_a! })).json() as { entries: Array<{ premisesId: string | null }> }
    expect(cashier.entries.map((e) => e.premisesId)).toEqual([null])
    const ownerView = (await call('GET', `${C}/products/${p.id}/prices`, { jar: jars.owner_a! })).json() as { entries: unknown[] }
    expect(ownerView.entries).toHaveLength(2)
  })
})

describe('audit (AC-27)', () => {
  it('every assortment, price and tax change is in the chain, which still verifies', async () => {
    const rows = await withTenant(api, ids.org_a!, (t) => t`select distinct action from audit_events
      where action in ('catalogue.assortment_added', 'catalogue.assortment_updated', 'catalogue.price_set', 'catalogue.price_cancelled', 'catalogue.tax_code_set')`)
    expect(rows.map((r) => r.action as string).sort()).toEqual(
      ['catalogue.assortment_added', 'catalogue.assortment_updated', 'catalogue.price_cancelled', 'catalogue.price_set', 'catalogue.tax_code_set'].sort(),
    )
    const report = await withTenant(api, ids.org_a!, (t) => verifyAuditChain(t, ids.org_a!))
    expect(report.ok).toBe(true)
  })
})
