/**
 * The catalogue against a real Postgres, API as the non-superuser role (Phase 2 Step 2.1, AC-09;
 * decided 7 Dec 2026): products with a box → strip → tablet hierarchy, factors refused unless whole,
 * one pharmacist reviews and approves as two steps, only the Owner activates, either suspends; clinical
 * details and pack factors frozen from Approved on.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, ensureApiLoginRole, withTenant } from '@hola/db'
import { baseUnits, packLadder } from '@hola/rules'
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
apiUrl.username = 'hola_api_cataloguetest'
apiUrl.password = 'hola_api_cataloguetest_pw'
let api: ReturnType<typeof createDb>['client']
let app: ReturnType<typeof buildApp>
const ids: Record<string, string> = {}
const { call, session } = client(() => app, ORIGIN)
const jars: Record<string, Jar> = {}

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
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name, login_code) values (${'Catalogue ' + org}, ${'k' + org + run}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    const [pr] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'K' + org.toUpperCase() + run}, ${'Premises ' + org}, 'Retail Pharmacy') returning id`
    ids[`org_${org}`] = o!.id
    ids[`prem_${org}`] = pr!.id
  }
  const people: Array<[string, 'a' | 'b', string, boolean]> = [
    ['owner_a', 'a', 'Owner', true],
    ['pharm_a', 'a', 'Superintendent / PIC', true],
    ['pic_nocred_a', 'a', 'Superintendent / PIC', true],
    ['gm_a', 'a', 'General Manager', true],
    ['cash_a', 'a', 'Cashier', false],
    ['owner_b', 'b', 'Owner', true],
  ]
  const identity = app.identity!
  for (const [k, org, role, mfa] of people) {
    const orgId = ids[`org_${org}`]!
    const [u] = await owner`insert into users (organization_id, full_name) values (${orgId}, ${k}) returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id)
      values (${orgId}, ${u!.id}, ${role}, ${role === 'Owner' ? null : ids[`prem_${org}`]!})`
    ids[`user_${k}`] = u!.id
    const r = await createStaffLogin(
      { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false },
      { organizationId: orgId, userId: u!.id, staffNumber: k.replace(/_/g, '-'), name: k, password: PW },
    )
    jars[k] = await session(r.login, mfa)
  }
  // pharm_a is the catalogue steward: a verified, unexpired Pharmacist credential (fictional demo data).
  const doc = randomUUID()
  await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${doc}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${ids.org_a! + '/' + doc}, ${ids.user_pharm_a!})`
  await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
    values (${ids.org_a!}, ${ids.user_pharm_a!}, ${ids.prem_a!}, 'Pharmacist', 'DEMO-PH', 'Fictional council (demo)', 'Verified', '2030-12-31', ${doc}, ${ids.user_owner_a!})`
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

const P = '/v1/catalogue/products'
type Pack = { id: string; code: string; label: string; factor: number; gtin: string | null; internalCode: string; retiredOn: string | null }
type Product = {
  id: string
  lifecycle: string
  revision: number
  strength: string | null
  packs: Pack[]
  reviewedBy: string | null
  approvedBy: string | null
  allowed: { edit: boolean; editClinical: boolean; addPack: boolean; moves: string[] }
}
const PACKS = [
  { code: 'TAB', label: 'Tablet', factor: 1 },
  { code: 'STRIP', label: 'Strip of 10 tablets', factor: 10 },
  { code: 'BOX', label: 'Box of 10 strips', factor: 100 },
]
const body = (over: object = {}) => ({ genericName: `Demo paracetamol ${run}`, strength: '500 mg', dosageForm: 'Tablet', route: 'Oral', category: 'Medicine', baseUnit: 'tablet', packs: PACKS, ...over })
async function create(who = 'owner_a', over: object = {}): Promise<Product> {
  const res = await call('POST', P, { jar: jars[who]!, body: body(over) })
  expect(res.statusCode).toBe(201)
  return res.json() as Product
}
const get = async (id: string, who = 'owner_a') => (await call('GET', `${P}/${id}`, { jar: jars[who]! })).json() as Product
const move = async (who: string, id: string, to: string, extra: { reason?: string; revision?: number } = {}) =>
  call('POST', `${P}/${id}/lifecycle`, { jar: jars[who]!, body: { to, revision: extra.revision ?? (await get(id)).revision, ...(extra.reason ? { reason: extra.reason } : {}) } })
async function approved(): Promise<Product> {
  const p = await create()
  expect((await move('pharm_a', p.id, 'Reviewed')).statusCode).toBe(200)
  expect((await move('pharm_a', p.id, 'Approved')).statusCode).toBe(200)
  return get(p.id)
}

describe('AC-09: products with a box → strip → tablet hierarchy', () => {
  it('1 box = 10 strips = 100 tablets; each pack gets its own internal code, never a GTIN', async () => {
    const p = await create()
    expect(p.lifecycle).toBe('Draft')
    const box = p.packs.find((k) => k.code === 'BOX')!
    expect(baseUnits(1, box)).toBe(100)
    expect(packLadder(p.packs).map((s) => [s.code, s.contains])).toEqual([
      ['BOX', { count: 10, code: 'STRIP' }],
      ['STRIP', { count: 10, code: 'TAB' }],
      ['TAB', null],
    ])
    for (const k of p.packs) expect(k.internalCode).toMatch(/^P\d{6,}-[A-Z]+$/)
  })

  it('refuses a factor of 0 or 2.5, a missing base unit, and packs that do not break into whole units', async () => {
    const bad = async (packs: object[]) => (await call('POST', P, { jar: jars.owner_a!, body: body({ packs }) })).json() as { error: { code: string; message: string } }
    expect((await bad([PACKS[0]!, { code: 'BOX', label: 'Box', factor: 0 }])).error.code).toBe('pack_factor_invalid')
    expect((await bad([PACKS[0]!, { code: 'BOX', label: 'Box', factor: 2.5 }])).error).toMatchObject({ code: 'pack_factor_invalid', message: expect.stringContaining('0 or 2.5') })
    expect((await bad([PACKS[1]!, PACKS[2]!])).error.code).toBe('pack_base_missing')
    expect((await bad([...PACKS.slice(0, 2), { code: 'BOX', label: 'Box', factor: 25 }])).error.code).toBe('pack_not_whole_multiple')
    expect((await bad([{ ...PACKS[0]!, gtin: '4006381333932' }])).error.code).toBe('gtin_check_digit')
  })

  it('keeps a GTIN exactly as supplied, and one GTIN identifies one pack in use', async () => {
    const p = await create('owner_a', { packs: [{ ...PACKS[0]!, gtin: '00012345600012' }, PACKS[1]!, PACKS[2]!] })
    expect(p.packs.find((k) => k.code === 'TAB')!.gtin).toBe('00012345600012')
    const res = await call('POST', P, { jar: jars.owner_a!, body: body({ packs: [{ ...PACKS[0]!, gtin: '00012345600012' }] }) })
    expect(res.json()).toMatchObject({ error: { code: 'gtin_taken' } })
  })

  it('refuses unknown fields: lifecycle, demo and internal codes are never set by the client', async () => {
    for (const extra of [{ lifecycle: 'Active' }, { demo: true }, { organizationId: ids.org_b }]) {
      expect((await call('POST', P, { jar: jars.owner_a!, body: body(extra) })).json()).toMatchObject({ error: { code: 'invalid_body' } })
    }
    expect((await call('POST', P, { jar: jars.owner_a!, body: body({ packs: [{ ...PACKS[0]!, internalCode: '123' }] }) })).statusCode).toBe(400)
  })
})

describe('who edits and who reads', () => {
  it('the Owner and a pharmacist with a valid credential create; a GM, a cashier or a PIC without a credential cannot', async () => {
    await create('pharm_a')
    for (const who of ['gm_a', 'cash_a', 'pic_nocred_a']) {
      expect((await call('POST', P, { jar: jars[who]!, body: body() })).statusCode).toBe(403)
    }
  })

  it('every staff member reads and searches by name, GTIN or internal code; another organization sees nothing (AC-01)', async () => {
    const p = await create('owner_a', { genericName: `Searchable ${run}` })
    for (const who of ['cash_a', 'gm_a']) {
      const list = (await call('GET', `${P}?q=${encodeURIComponent('searchable ' + run)}`, { jar: jars[who]! })).json() as Array<{ id: string }>
      expect(list.map((r) => r.id)).toEqual([p.id])
    }
    const code = p.packs[0]!.internalCode
    expect(((await call('GET', `${P}?q=${code}`, { jar: jars.cash_a! })).json() as Array<{ id: string }>).map((r) => r.id)).toEqual([p.id])
    expect((await call('GET', `${P}/${p.id}`, { jar: jars.owner_b! })).statusCode).toBe(404)
    expect(((await call('GET', `${P}?q=${encodeURIComponent('searchable ' + run)}`, { jar: jars.owner_b! })).json() as unknown[]).length).toBe(0)
    expect((await call('PATCH', `${P}/${p.id}`, { jar: jars.owner_b!, body: { brandName: 'X' } })).statusCode).toBe(404)
  })
})

describe('lifecycle (spec §6.5; decided 7 Dec 2026)', () => {
  it('one pharmacist reviews and approves as two recorded steps; the Owner can do neither', async () => {
    const p = await create()
    expect(p.allowed.moves).toEqual(['Withdrawn'])
    expect((await move('owner_a', p.id, 'Reviewed')).json()).toMatchObject({ error: { code: 'not_permitted' } })
    expect((await move('pic_nocred_a', p.id, 'Reviewed')).statusCode).toBe(403)
    expect((await get(p.id, 'pharm_a')).allowed.moves).toEqual(['Reviewed', 'Withdrawn'])
    expect((await move('pharm_a', p.id, 'Approved')).json()).toMatchObject({ error: { code: 'lifecycle_move_not_allowed' } })
    expect((await move('pharm_a', p.id, 'Reviewed')).json()).toMatchObject({ lifecycle: 'Reviewed', reviewedBy: ids.user_pharm_a })
    expect((await move('owner_a', p.id, 'Approved')).statusCode).toBe(403)
    expect((await move('pharm_a', p.id, 'Approved')).json()).toMatchObject({ lifecycle: 'Approved', approvedBy: ids.user_pharm_a })
  })

  it('a review or approval applies only to the revision its maker saw', async () => {
    const p = await create()
    expect((await move('pharm_a', p.id, 'Reviewed', { revision: p.revision - 1 })).json()).toMatchObject({ error: { code: 'product_changed' } })
    await move('pharm_a', p.id, 'Reviewed')
    const seen = (await get(p.id)).revision
    // The Owner edits after the review: the clinical change sends it back to Draft.
    expect((await call('PATCH', `${P}/${p.id}`, { jar: jars.owner_a!, body: { strength: '1 g' } })).json()).toMatchObject({ lifecycle: 'Draft', reviewedBy: null })
    expect((await move('pharm_a', p.id, 'Approved', { revision: seen })).statusCode).toBe(409)
    // An edit that changes nothing keeps the review and the revision; any real edit, even to storage, sends it back to Draft.
    await move('pharm_a', p.id, 'Reviewed')
    const r = (await get(p.id)).revision
    expect((await call('PATCH', `${P}/${p.id}`, { jar: jars.owner_a!, body: { strength: '1 g' } })).json()).toMatchObject({ lifecycle: 'Reviewed', revision: r })
    expect((await call('PATCH', `${P}/${p.id}`, { jar: jars.owner_a!, body: { storage: 'Below 30 °C' } })).json()).toMatchObject({ lifecycle: 'Draft', reviewedBy: null })
    expect((await move('pharm_a', p.id, 'Approved', { revision: r })).statusCode).toBe(409)
  })

  it('only the Owner makes an Approved product Active', async () => {
    const p = await approved()
    expect((await move('pharm_a', p.id, 'Active')).statusCode).toBe(403)
    expect((await get(p.id)).allowed.moves).toEqual(['Active', 'Withdrawn'])
    expect((await move('owner_a', p.id, 'Active')).json()).toMatchObject({ lifecycle: 'Active' })
  })

  it("a pharmacist's suspension is lifted only by a pharmacist; the Owner's by the Owner; both need a reason", async () => {
    const p = await approved()
    await move('owner_a', p.id, 'Active')
    expect((await move('pharm_a', p.id, 'Suspended')).json()).toMatchObject({ error: { code: 'reason_required' } })
    expect((await move('pharm_a', p.id, 'Suspended', { reason: 'Quality concern (demo)' })).json()).toMatchObject({ lifecycle: 'Suspended' })
    expect((await move('owner_a', p.id, 'Active')).statusCode).toBe(403)
    expect((await move('pharm_a', p.id, 'Active')).json()).toMatchObject({ lifecycle: 'Active' })
    await move('owner_a', p.id, 'Suspended', { reason: 'Supplier dispute (demo)' })
    expect((await get(p.id, 'pharm_a')).allowed.moves).toEqual(['Withdrawn'])
    expect((await move('owner_a', p.id, 'Active')).json()).toMatchObject({ lifecycle: 'Active' })
  })

  it('Withdrawn is final: nothing about the product changes afterwards', async () => {
    const p = await create()
    expect((await move('owner_a', p.id, 'Withdrawn')).json()).toMatchObject({ error: { code: 'reason_required' } })
    await move('owner_a', p.id, 'Withdrawn', { reason: 'Duplicate entry (demo)' })
    expect((await call('PATCH', `${P}/${p.id}`, { jar: jars.owner_a!, body: { brandName: 'X' } })).json()).toMatchObject({ error: { code: 'product_withdrawn' } })
    expect((await call('POST', `${P}/${p.id}/packs`, { jar: jars.owner_a!, body: { code: 'CASE', label: 'Case', factor: 1000 } })).statusCode).toBe(409)
    expect((await get(p.id)).allowed).toEqual({ edit: false, editClinical: false, addPack: false, moves: [], setTaxCode: false })
  })
})

describe('changes after approval (decided 7 Dec 2026)', () => {
  it('clinical and regulatory details and pack factors are frozen; only a pharmacist changes a label, GTIN, storage or brand', async () => {
    const p = await approved()
    for (const frozen of [{ strength: '1 g' }, { registrationReference: 'TMDA/DEMO/9' }, { manufacturer: 'Other Ltd' }, { category: 'Cosmetic' }]) {
      expect((await call('PATCH', `${P}/${p.id}`, { jar: jars.pharm_a!, body: frozen })).json()).toMatchObject({ error: { code: 'product_frozen' } })
    }
    const box = p.packs.find((k) => k.code === 'BOX')!
    expect((await call('PATCH', `${P}/${p.id}/packs/${box.id}`, { jar: jars.pharm_a!, body: { factor: 50 } })).json()).toMatchObject({ error: { code: 'product_frozen' } })
    expect((await get(p.id)).allowed.edit).toBe(false)
    expect((await call('PATCH', `${P}/${p.id}/packs/${box.id}`, { jar: jars.owner_a!, body: { gtin: '4006381333931' } })).statusCode).toBe(403)
    expect((await call('PATCH', `${P}/${p.id}`, { jar: jars.owner_a!, body: { storage: 'Below 25 °C' } })).statusCode).toBe(403)
    expect((await call('POST', `${P}/${p.id}/packs/${box.id}/retire`, { jar: jars.owner_a!, body: { reason: 'Owner tidy-up (demo)' } })).statusCode).toBe(403)
    const ok = await call('PATCH', `${P}/${p.id}/packs/${box.id}`, { jar: jars.pharm_a!, body: { label: 'Box (10 × 10)', gtin: '4006381333931' } })
    expect(ok.json()).toMatchObject({ lifecycle: 'Approved' })
    expect((await call('PATCH', `${P}/${p.id}`, { jar: jars.pharm_a!, body: { brandName: 'Demo brand', storage: 'Below 25 °C' } })).statusCode).toBe(200)
  })

  it('only a pharmacist adds a pack to an approved product, and the hierarchy must stay whole', async () => {
    const p = await approved()
    expect((await call('POST', `${P}/${p.id}/packs`, { jar: jars.owner_a!, body: { code: 'CASE', label: 'Case of 10 boxes', factor: 1000 } })).statusCode).toBe(403)
    expect((await call('POST', `${P}/${p.id}/packs`, { jar: jars.pharm_a!, body: { code: 'CASE', label: 'Case', factor: 150 } })).json()).toMatchObject({ error: { code: 'pack_not_whole_multiple' } })
    const res = await call('POST', `${P}/${p.id}/packs`, { jar: jars.pharm_a!, body: { code: 'CASE', label: 'Case of 10 boxes', factor: 1000 } })
    expect(res.statusCode).toBe(201)
    expect((res.json() as Product).packs.map((k) => k.code)).toEqual(['CASE', 'BOX', 'STRIP', 'TAB'])
  })

  it('a pack is retired, never deleted; the base unit cannot be retired; a retired code can be used again', async () => {
    const p = await approved()
    const tab = p.packs.find((k) => k.code === 'TAB')!
    const box = p.packs.find((k) => k.code === 'BOX')!
    expect((await call('POST', `${P}/${p.id}/packs/${tab.id}/retire`, { jar: jars.pharm_a!, body: { reason: 'Not sold singly' } })).json()).toMatchObject({ error: { code: 'pack_base_missing' } })
    expect((await call('POST', `${P}/${p.id}/packs/${box.id}/retire`, { jar: jars.pharm_a!, body: {} })).statusCode).toBe(400)
    const retired = (await call('POST', `${P}/${p.id}/packs/${box.id}/retire`, { jar: jars.pharm_a!, body: { reason: 'Supplier changed the box (demo)' } })).json() as Product
    expect(retired.packs.find((k) => k.id === box.id)!.retiredOn).not.toBeNull()
    const again = (await call('POST', `${P}/${p.id}/packs`, { jar: jars.pharm_a!, body: { code: 'BOX', label: 'Box of 5 strips', factor: 50 } })).json() as Product
    const newBox = again.packs.find((k) => k.code === 'BOX' && k.retiredOn === null)!
    expect(newBox.internalCode).toBe(`${box.internalCode}-2`)
    expect((await call('PATCH', `${P}/${p.id}/packs/${box.id}`, { jar: jars.pharm_a!, body: { label: 'x' } })).json()).toMatchObject({ error: { code: 'pack_retired' } })
    // A new pack coded BOX-2 must not collide with the internal code the re-added BOX already holds (…-BOX-2).
    const res = await call('POST', `${P}/${p.id}/packs`, { jar: jars.pharm_a!, body: { code: 'BOX-2', label: 'Hospital box', factor: 200 } })
    expect(res.statusCode).toBe(201)
    const codes = (res.json() as Product).packs.map((k) => k.internalCode)
    expect(new Set(codes).size).toBe(codes.length)
  })
})

describe('demo seed (Step 2.1)', () => {
  it('seeds one fictional product with a full hierarchy, labelled demo and left in Draft; a second run changes nothing', async () => {
    const first = await seedDemoCatalogue(owner, { loginCode: 'ka' + run })
    expect(first.created).toBe(true)
    const p = (await get(first.productId)) as Product & { demo: boolean; genericName: string }
    expect(p).toMatchObject({ demo: true, lifecycle: 'Draft', genericName: expect.stringContaining('fictional demo') })
    expect(packLadder(p.packs).map((s) => [s.code, s.factor])).toEqual([['BOX', 100], ['STRIP', 10], ['TAB', 1]])
    expect(p.packs.every((k) => k.gtin === null)).toBe(true)
    expect(await seedDemoCatalogue(owner, { loginCode: 'ka' + run })).toEqual({ productId: first.productId, created: false, ruleVersionCreated: false, assortmentAdded: 0, pricesAdded: 0 })
    await expect(seedDemoCatalogue(owner, { loginCode: 'nobody' + run })).rejects.toThrow(/No organization/)
  })

  it('a demo product is never approved, so it is never sold', async () => {
    const seeded = await seedDemoCatalogue(owner, { loginCode: 'ka' + run })
    expect((await move('pharm_a', seeded.productId, 'Reviewed')).statusCode).toBe(200)
    expect((await get(seeded.productId, 'pharm_a')).allowed.moves).toEqual(['Draft', 'Withdrawn'])
    expect((await move('pharm_a', seeded.productId, 'Approved')).json()).toMatchObject({ error: { code: 'lifecycle_move_not_allowed' } })
    expect((await move('pharm_a', seeded.productId, 'Draft', { reason: 'Demo stays in Draft' })).statusCode).toBe(200)
  })
})

describe('audit (AC-27)', () => {
  it('every catalogue change is in the chain, which still verifies', async () => {
    const rows = await withTenant(api, ids.org_a!, (t) => t`select distinct action from audit_events where entity_type = 'master_product'`)
    expect(rows.map((r) => r.action as string).sort()).toEqual(
      [
        'catalogue.pack_added',
        'catalogue.pack_retired',
        'catalogue.pack_updated',
        'catalogue.product_activated',
        'catalogue.product_approved',
        'catalogue.product_created',
        'catalogue.product_reactivated',
        'catalogue.product_returned_to_draft',
        'catalogue.product_reviewed',
        'catalogue.product_suspended',
        'catalogue.product_updated',
        'catalogue.product_withdrawn',
      ].sort(),
    )
    const report = await withTenant(api, ids.org_a!, (t) => verifyAuditChain(t, ids.org_a!))
    expect(report.ok).toBe(true)
  })
})
