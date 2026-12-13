/**
 * Regulatory rule versions against a real Postgres, API as the non-superuser role (Phase 2 Step 2.2, AC-05,
 * AC-06; decided 8 Dec 2026): the Owner or a pharmacist drafts and submits, only a pharmacist approves, the
 * Owner or a pharmacist suspends; a suspended version in force blocks the sale with no fallback; versions
 * take effect today or later; the eligibility answer names the version a sale records.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, ensureApiLoginRole, withTenant } from '@hola/db'
import { buildApp } from '../../app.ts'
import { inMemorySyncStore } from '../sync/store.ts'
import { createStaffLogin } from '../identity/service.ts'
import { verifyAuditChain } from '../audit/service.ts'
import { seedDemoCatalogue } from '../setup/demo-catalogue.ts'
import { client, PW, type Jar } from '../../test-support/http.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const ORIGIN = 'http://localhost:5173'
const run = randomBytes(3).toString('hex')
const owner = createDb(url, { max: 1 }).client
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_ruletest'
apiUrl.password = 'hola_api_ruletest_pw'
let api: ReturnType<typeof createDb>['client']
let app: ReturnType<typeof buildApp>
const ids: Record<string, string> = {}
const { call, session } = client(() => app, ORIGIN)
const jars: Record<string, Jar> = {}
let today = ''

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
  const [d] = await owner`select app_business_day()::text as d`
  today = d!.d as string
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name, login_code) values (${'Rules ' + org}, ${'r' + org + run}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    ids[`org_${org}`] = o!.id
    for (const [k, category] of [['retail', 'Retail Pharmacy'], ['addo', 'ADDO']] as const) {
      const [pr] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
        values (${o!.id}, ${le!.id}, ${'R' + k.toUpperCase().slice(0, 1) + org.toUpperCase() + run}, ${k + ' ' + org}, ${category}) returning id`
      ids[`${k}_${org}`] = pr!.id
    }
  }
  const people: Array<[string, 'a' | 'b', string, boolean]> = [
    ['owner_a', 'a', 'Owner', true],
    ['pharm_a', 'a', 'Superintendent / PIC', true],
    ['pic_nocred_a', 'a', 'Superintendent / PIC', true],
    ['cash_a', 'a', 'Cashier', false],
    ['owner_b', 'b', 'Owner', true],
  ]
  const identity = app.identity!
  for (const [k, org, role, mfa] of people) {
    const orgId = ids[`org_${org}`]!
    const [u] = await owner`insert into users (organization_id, full_name) values (${orgId}, ${k}) returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id)
      values (${orgId}, ${u!.id}, ${role}, ${role === 'Owner' ? null : ids[`retail_${org}`]!})`
    ids[`user_${k}`] = u!.id
    const r = await createStaffLogin(
      { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false },
      { organizationId: orgId, userId: u!.id, staffNumber: k.replace(/_/g, '-'), name: k, password: PW },
    )
    jars[k] = await session(r.login, mfa)
  }
  // pharm_a holds a verified, unexpired Pharmacist credential (fictional demo data).
  const doc = randomUUID()
  await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${doc}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${ids.org_a! + '/' + doc}, ${ids.user_pharm_a!})`
  const [cred] = await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
    values (${ids.org_a!}, ${ids.user_pharm_a!}, ${ids.retail_a!}, 'Pharmacist', 'DEMO-PH-R', 'Fictional council (demo)', 'Verified', '2030-12-31', ${doc}, ${ids.user_owner_a!})
    returning id`
  ids.cred_retail_a = cred!.id as string
  // pharm_a is also in charge at the ADDO, with a credential recorded there, so they can authorize these test
  // products in both ranges (Step 2.3 PR C: the credential must be recorded at that premises).
  await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${ids.org_a!}, ${ids.user_pharm_a!}, 'Superintendent / PIC', ${ids.addo_a!})`
  const doc2 = randomUUID()
  await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${doc2}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${'1'.repeat(64)}, ${ids.org_a! + '/' + doc2}, ${ids.user_pharm_a!})`
  const [cred2] = await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
    values (${ids.org_a!}, ${ids.user_pharm_a!}, ${ids.addo_a!}, 'Pharmacist', 'DEMO-PH-A', 'Fictional council (demo)', 'Verified', '2030-12-31', ${doc2}, ${ids.user_owner_a!})
    returning id`
  ids.cred_addo_a = cred2!.id as string
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

const P = '/v1/catalogue/products'
type Version = { id: string; version: number; status: string; revision: number; demo: boolean; submittedBy: string | null; approvedBy: string | null; allowed: { edit: boolean; moves: string[] } }
type List = { versions: Version[]; inForceId: string | null; today: string }
type Err = { error: { code: string } }

/** An Active product (Owner creates, the pharmacist reviews and approves, the Owner activates). */
async function activeProduct(): Promise<string> {
  const res = await call('POST', P, {
    jar: jars.owner_a!,
    body: { genericName: `Demo amoxicillin ${run} ${randomBytes(2).toString('hex')}`, category: 'Medicine', baseUnit: 'capsule', packs: [{ code: 'CAP', label: 'Capsule', factor: 1 }] },
  })
  const id = (res.json() as { id: string }).id
  for (const [who, to] of [['pharm_a', 'Reviewed'], ['pharm_a', 'Approved'], ['owner_a', 'Active']] as const) {
    const { revision } = (await call('GET', `${P}/${id}`, { jar: jars.owner_a! })).json() as { revision: number }
    expect((await call('POST', `${P}/${id}/lifecycle`, { jar: jars[who]!, body: { to, revision } })).statusCode).toBe(200)
  }
  // Both premises stock it (Step 2.3: a product not in a premises' assortment is never sold there). approved()
  // has the pharmacist in charge authorize it under each restricted version (Step 2.3 PR C, AC-31), so these tests
  // see what the rule version decides.
  for (const premises of [ids.retail_a!, ids.addo_a!]) {
    await owner`insert into premises_assortments (organization_id, premises_id, product_id, created_by)
      values (${ids.org_a!}, ${premises}, ${id}, ${ids.user_pharm_a!})`
  }
  return id
}

/** The pharmacist in charge authorizes the product in both ranges under rule version `versionId` (AC-31). */
async function authorizeInRanges(productId: string, versionId: string) {
  for (const [premises, credential] of [
    [ids.retail_a!, ids.cred_retail_a!],
    [ids.addo_a!, ids.cred_addo_a!],
  ] as const) {
    await owner`update premises_assortments set authorized_by = ${ids.user_pharm_a!}, authorization_credential_id = ${credential},
      authorized_rule_version_id = ${versionId}, updated_by = ${ids.user_pharm_a!} where premises_id = ${premises} and product_id = ${productId}`
  }
}
const content = (over: object = {}) => ({
  permittedCategories: ['Retail Pharmacy'],
  prescriptionRequired: false,
  controlled: false,
  sourceReference: 'Fictional demo — pharmacist to confirm',
  sourceAuthority: 'Fictional authority (demo)',
  sourceCheckedOn: today,
  effectiveFrom: today,
  effectiveTo: null,
  ...over,
})
const draft = async (productId: string, who = 'owner_a', over: object = {}) => {
  const res = await call('POST', `${P}/${productId}/rule-versions`, { jar: jars[who]!, body: content(over) })
  expect(res.statusCode).toBe(201)
  return res.json() as Version
}
const list = async (productId: string) => (await call('GET', `${P}/${productId}/rule-versions`, { jar: jars.owner_a! })).json() as List
const current = async (productId: string, id: string) => (await list(productId)).versions.find((v) => v.id === id)!
const move = async (who: string, productId: string, id: string, to: string, reason?: string) =>
  call('POST', `${P}/${productId}/rule-versions/${id}/status`, { jar: jars[who]!, body: { to, revision: (await current(productId, id)).revision, ...(reason ? { reason } : {}) } })
async function approved(productId: string, over: object = {}) {
  const v = await draft(productId, 'owner_a', over)
  expect((await move('owner_a', productId, v.id, 'Pending review')).statusCode).toBe(200)
  expect((await move('pharm_a', productId, v.id, 'Approved')).statusCode).toBe(200)
  const o = over as { prescriptionRequired?: boolean; controlled?: boolean }
  if (o.prescriptionRequired || o.controlled) await authorizeInRanges(productId, v.id)
  return v
}
const eligibility = async (productId: string, premises: string, who = 'owner_a') =>
  call('GET', `/v1/catalogue/eligibility?productId=${productId}&premisesId=${ids[premises]!}`, { jar: jars[who]! })

describe('who moves a rule version (decided 8 Dec 2026)', () => {
  it('the Owner drafts and submits; the Owner and a PIC without a credential cannot approve; the pharmacist approves', async () => {
    const p = await activeProduct()
    const v = await draft(p)
    expect(v).toMatchObject({ version: 1, status: 'Draft', allowed: { edit: true, moves: ['Pending review'] } })
    expect((await move('owner_a', p, v.id, 'Pending review')).json()).toMatchObject({ status: 'Pending review', submittedBy: ids.user_owner_a })
    expect((await move('owner_a', p, v.id, 'Approved')).json()).toMatchObject({ error: { code: 'not_permitted' } })
    expect((await move('pic_nocred_a', p, v.id, 'Approved')).statusCode).toBe(403)
    expect((await move('pharm_a', p, v.id, 'Approved')).json()).toMatchObject({ status: 'Approved', approvedBy: ids.user_pharm_a })
  })

  it('the same pharmacist may submit and approve during the pilot; a cashier cannot draft; another organization sees nothing', async () => {
    const p = await activeProduct()
    const v = await draft(p, 'pharm_a')
    await move('pharm_a', p, v.id, 'Pending review')
    expect((await move('pharm_a', p, v.id, 'Approved')).json()).toMatchObject({ submittedBy: ids.user_pharm_a, approvedBy: ids.user_pharm_a })
    expect((await call('POST', `${P}/${p}/rule-versions`, { jar: jars.cash_a!, body: content() })).statusCode).toBe(403)
    expect((await call('GET', `${P}/${p}/rule-versions`, { jar: jars.owner_b! })).statusCode).toBe(404)
  })

  it('sending back to Draft and suspending need a reason; Suspended is final', async () => {
    const p = await activeProduct()
    const v = await draft(p)
    await move('owner_a', p, v.id, 'Pending review')
    expect(((await move('pharm_a', p, v.id, 'Draft')).json() as Err).error.code).toBe('reason_required')
    expect((await move('pharm_a', p, v.id, 'Draft', 'Source not checked yet')).statusCode).toBe(200)
    await move('owner_a', p, v.id, 'Pending review')
    await move('pharm_a', p, v.id, 'Approved')
    expect(((await move('owner_a', p, v.id, 'Suspended')).json() as Err).error.code).toBe('reason_required')
    expect((await move('owner_a', p, v.id, 'Suspended', 'Quality alert (demo)')).json()).toMatchObject({ status: 'Suspended', allowed: { moves: [] } })
    expect(((await move('pharm_a', p, v.id, 'Approved')).json() as Err).error.code).toBe('lifecycle_move_not_allowed')
  })
})

describe('only a Draft changes, and only from the revision its editor saw', () => {
  it('edits a Draft; an edit that changes nothing keeps the revision; a stale revision or a submitted version is refused', async () => {
    const p = await activeProduct()
    const v = await draft(p)
    const patch = (body: object) => call('PATCH', `${P}/${p}/rule-versions/${v.id}`, { jar: jars.owner_a!, body })
    expect((await patch({ revision: v.revision, prescriptionRequired: false })).json()).toMatchObject({ revision: v.revision })
    expect((await patch({ revision: v.revision, permittedCategories: ['Retail Pharmacy', 'ADDO'] })).json()).toMatchObject({ revision: v.revision + 1 })
    expect(((await patch({ revision: v.revision, controlled: true })).json() as Err).error.code).toBe('rule_version_changed')
    await move('owner_a', p, v.id, 'Pending review')
    expect(((await patch({ revision: (await current(p, v.id)).revision, controlled: true })).json() as Err).error.code).toBe('rule_version_frozen')
  })

  it('a draft may lack the source authority and checked day; it cannot be submitted without them (§3.4)', async () => {
    const p = await activeProduct()
    const v = await draft(p, 'owner_a', { sourceAuthority: null, sourceCheckedOn: null })
    expect(((await move('owner_a', p, v.id, 'Pending review')).json() as Err).error.code).toBe('rule_source_authority_required')
  })

  it('refuses a past start, no premises type and no source, in the caller’s words', async () => {
    const p = await activeProduct()
    const bad = async (over: object) => ((await call('POST', `${P}/${p}/rule-versions`, { jar: jars.owner_a!, body: content(over) })).json() as Err).error.code
    expect(await bad({ effectiveFrom: '2026-01-01' })).toBe('rule_effective_from_past')
    expect(await bad({ permittedCategories: [] })).toBe('rule_categories_required')
    expect(await bad({ sourceReference: ' ' })).toBe('rule_source_required')
    expect(await bad({ effectiveTo: today })).toBe('rule_effective_to_before_from')
    expect(await bad({ version: 3 })).toBe('invalid_body')
  })

  it('an approval never takes effect in the past: a version whose start passed while under review must be redrafted', async () => {
    const p = await activeProduct()
    const v = await draft(p)
    await move('owner_a', p, v.id, 'Pending review')
    await owner`update regulatory_rule_versions set status = 'Draft' where id = ${v.id}`
    await owner`update regulatory_rule_versions set effective_from = ${today}::date - 1 where id = ${v.id}`
    await owner`update regulatory_rule_versions set status = 'Pending review', submitted_by = ${ids.user_owner_a!} where id = ${v.id}`
    expect(((await move('pharm_a', p, v.id, 'Approved')).json() as Err).error.code).toBe('rule_effective_from_past')
  })
})

describe('AC-05 / AC-06: may this product be sold at this premises now?', () => {
  it('AC-06: an ADDO cannot sell a product outside its ruleset; a retail pharmacy can, and the answer names the version', async () => {
    const p = await activeProduct()
    expect((await eligibility(p, 'retail_a')).json()).toMatchObject({ status: 'notClassified', ruleVersionId: null })
    const v = await approved(p)
    expect((await eligibility(p, 'retail_a')).json()).toMatchObject({ status: 'eligible', ruleVersion: 1, ruleVersionId: v.id, premisesCategory: 'Retail Pharmacy' })
    expect((await eligibility(p, 'addo_a')).json()).toMatchObject({ status: 'notPermittedAtOutlet', premisesCategory: 'ADDO', ruleVersionId: v.id })
  })

  it('AC-05: a newer approved version in force applies; the older one stays on record for sales made under it', async () => {
    const p = await activeProduct()
    const v1 = await approved(p)
    const v2 = await approved(p, { permittedCategories: ['Retail Pharmacy', 'ADDO'], prescriptionRequired: true })
    expect((await eligibility(p, 'addo_a')).json()).toMatchObject({ status: 'prescriptionRequired', ruleVersion: 2, ruleVersionId: v2.id })
    const l = await list(p)
    expect(l.inForceId).toBe(v2.id)
    expect(l.versions.map((v) => [v.id, v.status])).toEqual([[v2.id, 'Approved'], [v1.id, 'Approved']])
  })

  it('a controlled medicine needs a pharmacist even without the prescription flag (compliance review)', async () => {
    const p = await activeProduct()
    const v = await approved(p, { controlled: true, prescriptionRequired: false })
    expect((await eligibility(p, 'retail_a')).json()).toMatchObject({ status: 'controlledRequiresPharmacist', ruleVersionId: v.id })
  })

  it('an approval may not silently cancel a version scheduled to start later (security review)', async () => {
    const p = await activeProduct()
    await approved(p)
    const later = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * 86_400_000).toISOString().slice(0, 10)
    await approved(p, { effectiveFrom: later, prescriptionRequired: true })
    const v3 = await draft(p)
    await move('owner_a', p, v3.id, 'Pending review')
    expect(((await move('pharm_a', p, v3.id, 'Approved')).json() as Err).error.code).toBe('rule_overrides_scheduled')
  })

  it('suspending the version in force blocks the sale everywhere: the older version does not come back', async () => {
    const p = await activeProduct()
    await approved(p)
    const v2 = await approved(p)
    await move('pharm_a', p, v2.id, 'Suspended', 'Classification under review (demo)')
    expect((await eligibility(p, 'retail_a')).json()).toMatchObject({ status: 'ruleSuspended', ruleVersion: 2 })
    const v3 = await approved(p)
    expect((await eligibility(p, 'retail_a')).json()).toMatchObject({ status: 'eligible', ruleVersionId: v3.id })
  })

  it('a product that is not Active is never sellable, whatever its rule version; staff ask only about their own premises', async () => {
    const p = await activeProduct()
    await approved(p)
    expect((await eligibility(p, 'retail_a', 'cash_a')).json()).toMatchObject({ status: 'eligible' })
    expect((await eligibility(p, 'addo_a', 'cash_a')).statusCode).toBe(403)
    const { revision } = (await call('GET', `${P}/${p}`, { jar: jars.owner_a! })).json() as { revision: number }
    await call('POST', `${P}/${p}/lifecycle`, { jar: jars.owner_a!, body: { to: 'Suspended', revision, reason: 'Recall (demo)' } })
    expect((await eligibility(p, 'retail_a')).json()).toMatchObject({ status: 'notActive', ruleVersionId: null })
    expect((await eligibility(p, 'retail_b', 'owner_a')).statusCode).toBe(404)
  })
})

describe('demo seed (Step 2.2)', () => {
  it('gives the demo product one rule version, submitted and labelled fictional demo, which is never approved', async () => {
    const [o] = await owner`select login_code from organizations where id = ${ids.org_a!}`
    const first = await seedDemoCatalogue(owner, { loginCode: o!.login_code as string })
    expect(first).toMatchObject({ created: true, ruleVersionCreated: true })
    const l = (await call('GET', `${P}/${first.productId}/rule-versions`, { jar: jars.pharm_a! })).json() as List & { versions: Array<Version & { sourceReference: string }> }
    expect(l.versions).toHaveLength(1)
    expect(l.versions[0]).toMatchObject({ status: 'Pending review', demo: true, sourceReference: expect.stringContaining('pharmacist to confirm'), allowed: { moves: ['Draft'] } })
    expect(((await move('pharm_a', first.productId, l.versions[0]!.id, 'Approved')).json() as Err).error.code).toBe('lifecycle_move_not_allowed')
    expect(await seedDemoCatalogue(owner, { loginCode: o!.login_code as string })).toEqual({ productId: first.productId, created: false, ruleVersionCreated: false, assortmentAdded: 0, pricesAdded: 0 })
  })
})

describe('audit (AC-27)', () => {
  it('every rule version change is in the chain, which still verifies', async () => {
    const rows = await withTenant(api, ids.org_a!, (t) => t`select distinct action from audit_events where entity_type = 'regulatory_rule_version'`)
    expect(rows.map((r) => r.action as string).sort()).toEqual(
      [
        'catalogue.rule_version_approved',
        'catalogue.rule_version_drafted',
        'catalogue.rule_version_returned_to_draft',
        'catalogue.rule_version_submitted',
        'catalogue.rule_version_suspended',
        'catalogue.rule_version_updated',
      ].sort(),
    )
    const report = await withTenant(api, ids.org_a!, (t) => verifyAuditChain(t, ids.org_a!))
    expect(report.ok).toBe(true)
  })
})
