/**
 * Premises assortment, prices and tax codes against a real Postgres, API as the non-superuser role (Phase 2
 * Step 2.3; V2.1 §3; decided 8 Dec 2026): the Owner anywhere and a General Manager at their own premises manage
 * assortment and premises prices; organization prices and tax codes are the Owner's; prices are whole TZS per
 * pack from today on; a product not in a premises' assortment is never sold there. Step 2.3 PR C (V2.1 §17, AC-31,
 * provisional): a prescription or controlled medicine in a range waits for a Superintendent / PIC at that premises
 * with a valid Pharmacist credential.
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
    // In charge at premises one but without any credential.
    ['nocred_a', 'a', 'Superintendent / PIC', true],
    // In charge at premises two (with a credential), and General Manager at both premises.
    ['elsewhere_a', 'a', 'Superintendent / PIC', true],
    ['owner_b', 'b', 'Owner', true],
  ]
  const identity = app.identity!
  for (const [k, org, role, mfa] of people) {
    const orgId = ids[`org_${org}`]!
    const [u] = await owner`insert into users (organization_id, full_name) values (${orgId}, ${k}) returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id)
      values (${orgId}, ${u!.id}, ${role}, ${role === 'Owner' ? null : ids[`${k === 'elsewhere_a' ? 'two' : 'one'}_${org}`]!})`
    if (k === 'elsewhere_a') {
      await owner`insert into role_assignments (organization_id, user_id, role, premises_id)
        values (${orgId}, ${u!.id}, 'General Manager', ${ids.one_a!}), (${orgId}, ${u!.id}, 'General Manager', ${ids.two_a!})`
    }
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
  const doc2 = randomUUID()
  await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${doc2}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${'1'.repeat(64)}, ${ids.org_a! + '/' + doc2}, ${ids.user_elsewhere_a!})`
  await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
    values (${ids.org_a!}, ${ids.user_elsewhere_a!}, ${ids.two_a!}, 'Pharmacist', 'DEMO-PH-E', 'Fictional council (demo)', 'Verified', '2030-12-31', ${doc2}, ${ids.user_pharm_a!})`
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
type Row = {
  id: string
  productId: string
  warning: string | null
  active: boolean
  revision: number
  minQty: number | null
  reorderPoint: number | null
  maxQty: number | null
  authorizedBy: string | null
  authorizedAt: string | null
  authorizedRuleVersionId: string | null
  authorizedRuleVersion: number | null
  needsAuthorization: boolean
  authorizationTarget: { id: string; version: number; prescriptionRequired: boolean; controlled: boolean } | null
  awaitingAuthorization: boolean
}
const code = (r: { json: () => unknown }) => (r.json() as Err).error.code

/** A Draft product (Owner) with Tablet and Box packs; optionally made Active with an approved rule version for retail. */
async function product(opts: { active?: boolean; category?: string; rx?: boolean } = {}): Promise<Product> {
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
          prescriptionRequired: opts.rx ?? false,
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
    rangeAuthorized: boolean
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

describe('AC-31: prescription and controlled medicines in a range wait for the pharmacist at that premises (V2.1 §17, provisional)', () => {
  const rangeUrl = (premises: string, productId: string, what: string) => `${C}/premises/${ids[premises]!}/assortment/${productId}/${what}`
  const authorize = (who: string, premises: string, productId: string, revision: number, body: object = { attested: true }) =>
    call('POST', rangeUrl(premises, productId, 'authorize'), { jar: jars[who]!, body: { revision, ...body } })
  const decline = (who: string, premises: string, productId: string, body: object) => call('POST', rangeUrl(premises, productId, 'decline'), { jar: jars[who]!, body })
  const withdraw = (who: string, premises: string, productId: string, body: object) => call('POST', rangeUrl(premises, productId, 'withdraw'), { jar: jars[who]!, body })
  const patch = (who: string, premises: string, productId: string, body: object) =>
    call('PATCH', `${C}/premises/${ids[premises]!}/assortment/${productId}`, { jar: jars[who]!, body })
  const list = async (who: string, premises: string) =>
    (await call('GET', `${C}/premises/${ids[premises]!}/assortment`, { jar: jars[who]! })).json() as { rows: Row[]; allowed: { authorize: boolean } }
  const history = (assortmentId: string) =>
    withTenant(api, ids.org_a!, (t) => t`select kind, by_user_id, rule_version_id from premises_assortment_authorizations where assortment_id = ${assortmentId} order by occurred_at`)
  const actions = (entityId: string) =>
    withTenant(api, ids.org_a!, (t) => t`select action, actor_user_id, reason from audit_events where entity_id = ${entityId} order by chain_position`)
  /** A further approved rule version, in force from today (the highest covering version wins). */
  async function newVersion(productId: string, flags: { prescriptionRequired: boolean; controlled: boolean }) {
    const v = (
      await call('POST', `${C}/products/${productId}/rule-versions`, {
        jar: jars.owner_a!,
        body: {
          permittedCategories: ['Retail Pharmacy'],
          ...flags,
          sourceReference: 'Fictional demo — pharmacist to confirm',
          sourceAuthority: 'Fictional authority (demo)',
          sourceCheckedOn: today,
          effectiveFrom: today,
          effectiveTo: null,
        },
      })
    ).json() as { id: string; revision: number; version: number }
    const sub = (await call('POST', `${C}/products/${productId}/rule-versions/${v.id}/status`, { jar: jars.owner_a!, body: { to: 'Pending review', revision: v.revision } })).json() as { revision: number }
    expect((await call('POST', `${C}/products/${productId}/rule-versions/${v.id}/status`, { jar: jars.pharm_a!, body: { to: 'Approved', revision: sub.revision } })).statusCode).toBe(200)
    return v
  }

  it('AC-05, AC-31: a General Manager adds one; it waits, and the sale check refuses it until the pharmacist there authorizes with the attestation', async () => {
    const p = await product({ active: true, rx: true })
    const added = (await addRow('gm_a', 'one_a', p.id)).json() as Row
    expect(added).toMatchObject({ authorizedBy: null, authorizedAt: null, needsAuthorization: true, awaitingAuthorization: true, authorizationTarget: { version: 1, prescriptionRequired: true } })
    expect(await eligibility(p.id, 'one_a')).toMatchObject({ status: 'notAuthorizedInRange', inAssortment: true, rangeAuthorized: false })
    expect((await list('gm_a', 'one_a')).allowed.authorize).toBe(false)
    expect((await list('pharm_a', 'one_a')).allowed.authorize).toBe(true)
    expect((await list('elsewhere_a', 'one_a')).allowed.authorize).toBe(false)

    // App role is not professional authority: the Owner, the General Manager, a PIC without a credential, and the
    // pharmacist in charge at another premises (credential recorded there, General Manager here) are all refused.
    for (const who of ['owner_a', 'gm_a', 'nocred_a', 'elsewhere_a']) {
      const res = await authorize(who, 'one_a', p.id, added.revision)
      expect([who, res.statusCode, code(res)]).toEqual([who, 403, 'not_permitted'])
    }
    // The attestation is required.
    expect((await authorize('pharm_a', 'one_a', p.id, added.revision, {})).statusCode).toBe(400)
    expect((await authorize('pharm_a', 'one_a', p.id, added.revision, { attested: false })).statusCode).toBe(400)
    expect(code(await authorize('pharm_a', 'one_a', p.id, added.revision + 1))).toBe('assortment_changed')
    const res = await authorize('pharm_a', 'one_a', p.id, added.revision)
    expect(res.statusCode).toBe(200)
    const done = res.json() as Row
    expect(done).toMatchObject({ authorizedBy: ids.user_pharm_a, authorizedRuleVersion: 1, awaitingAuthorization: false })
    const [stored] = await owner`select c.registration_number from premises_assortments a join professional_credentials c on c.id = a.authorization_credential_id where a.id = ${added.id}`
    expect(stored!.registration_number).toBe('DEMO-PH-P')
    expect(await eligibility(p.id, 'one_a')).toMatchObject({ status: 'prescriptionRequired', rangeAuthorized: true })
    // A retry of the same request returns the authorization; a later one is refused.
    const again = await authorize('pharm_a', 'one_a', p.id, added.revision)
    expect([again.statusCode, (again.json() as Row).revision]).toEqual([200, done.revision])
    expect(code(await authorize('pharm_a', 'one_a', p.id, done.revision))).toBe('range_already_authorized')
    expect((await history(added.id)).map((h) => [h.kind, h.by_user_id])).toEqual([['Authorized', ids.user_pharm_a]])
    expect((await actions(added.id)).map((e) => [e.action, e.actor_user_id])).toEqual([
      ['catalogue.assortment_added', ids.user_gm_a],
      ['catalogue.assortment_authorized', ids.user_pharm_a],
    ])
  })

  it('adding or putting back never authorizes, even for the pharmacist in charge; taking it out clears it', async () => {
    const p = await product({ active: true, rx: true })
    // elsewhere_a is General Manager at both premises and in charge, with a credential, at premises two.
    let row = (await addRow('elsewhere_a', 'two_a', p.id)).json() as Row
    expect(row).toMatchObject({ authorizedBy: null, awaitingAuthorization: true })
    row = (await authorize('elsewhere_a', 'two_a', p.id, row.revision)).json() as Row
    expect(row.authorizedBy).toBe(ids.user_elsewhere_a)
    // Stock level changes keep it; taking it out clears it; putting it back waits again.
    row = (await patch('elsewhere_a', 'two_a', p.id, { maxQty: 500, revision: row.revision })).json() as Row
    expect(row.authorizedBy).toBe(ids.user_elsewhere_a)
    row = (await patch('elsewhere_a', 'two_a', p.id, { active: false, revision: row.revision })).json() as Row
    expect(row).toMatchObject({ active: false, authorizedBy: null })
    row = (await patch('elsewhere_a', 'two_a', p.id, { active: true, revision: row.revision })).json() as Row
    expect(row).toMatchObject({ active: true, authorizedBy: null, awaitingAuthorization: true })
    expect((await eligibility(p.id, 'two_a')).status).toBe('notAuthorizedInRange')
    // Taking it out is not a withdrawal: the history records the authorization as cleared, by whoever took it out.
    expect((await history(row.id)).map((h) => [h.kind, h.by_user_id])).toEqual([
      ['Authorized', ids.user_elsewhere_a],
      ['Cleared', ids.user_elsewhere_a],
    ])
  })

  it('AC-05, AC-31: a new approved rule version needs a new authorization under it', async () => {
    const p = await product({ active: true, rx: true })
    let row = (await addRow('gm_a', 'one_a', p.id)).json() as Row
    row = (await authorize('pharm_a', 'one_a', p.id, row.revision)).json() as Row
    expect(row.authorizedRuleVersion).toBe(1)
    const v2 = await newVersion(p.id, { prescriptionRequired: true, controlled: true })
    row = (await list('owner_a', 'one_a')).rows.find((r) => r.productId === p.id)!
    expect(row).toMatchObject({ authorizedRuleVersion: 1, awaitingAuthorization: true, authorizationTarget: { id: v2.id, controlled: true } })
    expect((await eligibility(p.id, 'one_a')).status).toBe('notAuthorizedInRange')
    // The earlier authorization no longer covers the sale, so there is nothing to withdraw.
    expect(code(await withdraw('pharm_a', 'one_a', p.id, { revision: row.revision, reason: 'Old version' }))).toBe('range_not_authorized')
    row = (await authorize('pharm_a', 'one_a', p.id, row.revision)).json() as Row
    expect(row).toMatchObject({ authorizedRuleVersionId: v2.id, awaitingAuthorization: false })
    expect((await eligibility(p.id, 'one_a')).status).not.toBe('notAuthorizedInRange')
    expect((await history(row.id)).map((h) => h.kind)).toEqual(['Authorized', 'Authorized'])
  })

  it('the pharmacist in charge withdraws an authorization with a reason; it stays in the range and waits', async () => {
    const p = await product({ active: true, rx: true })
    let row = (await addRow('owner_a', 'two_a', p.id)).json() as Row
    expect(code(await withdraw('elsewhere_a', 'two_a', p.id, { revision: row.revision, reason: 'Not yet' }))).toBe('range_not_authorized')
    row = (await authorize('elsewhere_a', 'two_a', p.id, row.revision)).json() as Row
    // The Owner, the General Manager and the pharmacist at the other premises cannot withdraw it; a reason is required.
    for (const who of ['owner_a', 'gm_a', 'pharm_a']) {
      const res = await withdraw(who, 'two_a', p.id, { revision: row.revision, reason: 'Licence condition changed' })
      expect([who, res.statusCode]).toEqual([who, 403])
    }
    expect((await withdraw('elsewhere_a', 'two_a', p.id, { revision: row.revision })).statusCode).toBe(400)
    const res = await withdraw('elsewhere_a', 'two_a', p.id, { revision: row.revision, reason: 'Licence condition changed' })
    expect(res.statusCode).toBe(200)
    const out = res.json() as Row
    expect(out).toMatchObject({ active: true, authorizedBy: null, awaitingAuthorization: true })
    const retry = await withdraw('elsewhere_a', 'two_a', p.id, { revision: row.revision, reason: 'Licence condition changed' })
    expect([retry.statusCode, (retry.json() as Row).revision]).toEqual([200, out.revision])
    expect((await eligibility(p.id, 'two_a')).status).toBe('notAuthorizedInRange')
    expect((await history(row.id)).map((h) => [h.kind, h.by_user_id])).toEqual([
      ['Authorized', ids.user_elsewhere_a],
      ['Withdrawn', ids.user_elsewhere_a],
    ])
    const events = (await actions(row.id)).filter((e) => e.action === 'catalogue.assortment_authorization_withdrawn')
    expect(events.map((e) => [e.actor_user_id, e.reason])).toEqual([[ids.user_elsewhere_a, 'Licence condition changed']])
  })

  it('the pharmacist declines one awaiting authorization, with a reason; it leaves the range', async () => {
    const p = await product({ active: true, rx: true })
    const row = (await addRow('gm_a', 'one_a', p.id)).json() as Row
    expect((await decline('gm_a', 'one_a', p.id, { revision: row.revision, reason: 'Not for this branch' })).statusCode).toBe(403)
    expect((await decline('pharm_a', 'one_a', p.id, { revision: row.revision })).statusCode).toBe(400)
    const res = await decline('pharm_a', 'one_a', p.id, { revision: row.revision, reason: 'Not for this branch' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ active: false, authorizedBy: null })
    const retry = await decline('pharm_a', 'one_a', p.id, { revision: row.revision, reason: 'Not for this branch' })
    expect(retry.statusCode).toBe(200)
    expect(code(await decline('pharm_a', 'one_a', p.id, { revision: (res.json() as Row).revision, reason: 'Again' }))).toBe('range_not_active')
    const [e] = await withTenant(api, ids.org_a!, (t) => t`select reason from audit_events where entity_id = ${row.id} and action = 'catalogue.assortment_declined'`)
    expect(e!.reason).toBe('Not for this branch')
    expect((await eligibility(p.id, 'one_a')).status).toBe('notInAssortment')
  })

  it('AC-31: a stale authorize, withdraw or decline after a different change by the same person is a conflict, not a retry', async () => {
    const p = await product({ active: true, rx: true })
    // elsewhere_a manages the range at premises two and is in charge there.
    let row = (await addRow('elsewhere_a', 'two_a', p.id)).json() as Row
    row = (await authorize('elsewhere_a', 'two_a', p.id, row.revision)).json() as Row
    const seen = row.revision
    row = (await patch('elsewhere_a', 'two_a', p.id, { maxQty: 50, revision: seen })).json() as Row
    expect(code(await withdraw('elsewhere_a', 'two_a', p.id, { revision: seen, reason: 'Stale form' }))).toBe('assortment_changed')
    const waiting = (await addRow('elsewhere_a', 'two_a', (await product({ active: true, rx: true })).id)).json() as Row
    await patch('elsewhere_a', 'two_a', waiting.productId, { maxQty: 50, revision: waiting.revision })
    expect(code(await authorize('elsewhere_a', 'two_a', waiting.productId, waiting.revision))).toBe('assortment_changed')
    expect(row.authorizedBy).toBe(ids.user_elsewhere_a)
    const other = (await addRow('elsewhere_a', 'two_a', (await product({ active: true, rx: true })).id)).json() as Row
    const out = (await patch('elsewhere_a', 'two_a', other.productId, { active: false, revision: other.revision })).json() as Row
    expect(out.active).toBe(false)
    expect(code(await decline('elsewhere_a', 'two_a', other.productId, { revision: other.revision, reason: 'Stale form' }))).toBe('assortment_changed')
    const declined = await withTenant(api, ids.org_a!, (t) => t`select 1 from audit_events where entity_id = ${other.id} and action = 'catalogue.assortment_declined'`)
    expect(declined).toHaveLength(0)
  })

  it('an over-the-counter product needs no authorization; another organization cannot reach the premises', async () => {
    const p = await product({ active: true })
    const row = (await addRow('gm_a', 'one_a', p.id)).json() as Row
    expect(row).toMatchObject({ needsAuthorization: false, awaitingAuthorization: false, authorizationTarget: null })
    expect(code(await authorize('pharm_a', 'one_a', p.id, row.revision))).toBe('range_authorization_not_needed')
    expect((await eligibility(p.id, 'one_a')).status).toBe('eligible')
    const other = await authorize('owner_b', 'one_a', p.id, row.revision)
    expect(other.statusCode).toBe(404)
  })
})

describe('audit (AC-27)', () => {
  it('every assortment, price and tax change is in the chain, which still verifies', async () => {
    const rows = await withTenant(api, ids.org_a!, (t) => t`select distinct action from audit_events
      where action in ('catalogue.assortment_added', 'catalogue.assortment_updated', 'catalogue.assortment_authorized', 'catalogue.assortment_declined',
        'catalogue.assortment_authorization_withdrawn', 'catalogue.price_set', 'catalogue.price_cancelled', 'catalogue.tax_code_set')`)
    expect(rows.map((r) => r.action as string).sort()).toEqual(
      [
        'catalogue.assortment_added',
        'catalogue.assortment_updated',
        'catalogue.assortment_authorized',
        'catalogue.assortment_declined',
        'catalogue.assortment_authorization_withdrawn',
        'catalogue.price_cancelled',
        'catalogue.price_set',
        'catalogue.tax_code_set',
      ].sort(),
    )
    const report = await withTenant(api, ids.org_a!, (t) => verifyAuditChain(t, ids.org_a!))
    expect(report.ok).toBe(true)
  })
})
