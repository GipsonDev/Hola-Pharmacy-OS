/**
 * Premises activation and the Compliance Register against a real Postgres, API as the non-superuser role
 * (Phase 1 Step 1.6, AC-03; decided 6 Dec 2026): the readiness checklist is the premises gate; selling is
 * switched on only when the licence is verified by a pharmacist (never the premises' own PIC), the PIC is
 * named and holds a valid credential of the required designation there, by an Owner or the premises' GM.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, ensureApiLoginRole, withTenant } from '@hola/db'
import { buildApp } from '../../app.ts'
import { inMemorySyncStore } from '../sync/store.ts'
import { createStaffLogin } from '../identity/service.ts'
import { verifyAuditChain } from '../audit/service.ts'
import { memoryDocumentStore } from '../documents/store.ts'
import { client, PW, type Jar } from '../../test-support/http.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const ORIGIN = 'http://localhost:5173'
const run = randomBytes(3).toString('hex')
const owner = createDb(url, { max: 1 }).client
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_activationtest'
apiUrl.password = 'hola_api_activationtest_pw'
let api: ReturnType<typeof createDb>['client']
let app: ReturnType<typeof buildApp>
const ids: Record<string, string> = {}
const { call, session } = client(() => app, ORIGIN)
const jars: Record<string, Jar> = {}
let today = ''
let expiry = '' // a licence expiry 60 days ahead: in date, and within the 90-day reminder horizon

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = createDb(apiUrl.toString(), { max: 4 }).client
  app = buildApp({
    sync: { store: inMemorySyncStore(), authenticate: async () => null },
    documents: memoryDocumentStore(),
    identity: {
      sql: api,
      config: { secret: 'test-secret-test-secret-test-secret-0123456789', baseURL: 'http://localhost:3001', trustedOrigins: [ORIGIN], rateLimit: false, breachedPasswordCheck: false },
      audit: { record: () => {} },
    },
  })
  await app.ready()
  today = (await owner`select app_business_day()::text as d`)[0]!.d as string
  expiry = (await owner`select (app_business_day() + 60)::text as d`)[0]!.d as string
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name, login_code) values (${'Activation ' + org}, ${'v' + org + run}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    ids[`org_${org}`] = o!.id
    for (const [p, category] of org === 'a' ? [['a1', 'Retail Pharmacy'], ['a2', 'ADDO']] : [['b1', 'Retail Pharmacy']]) {
      const [pr] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
        values (${o!.id}, ${le!.id}, ${p!.toUpperCase() + run}, ${'Premises ' + p}, ${category!}) returning id`
      ids[`prem_${p}`] = pr!.id
    }
  }
  const people: Array<[string, 'a' | 'b', string, string | null, boolean]> = [
    ['owner_a', 'a', 'Owner', null, true],
    ['gm_a1', 'a', 'General Manager', 'a1', true],
    ['pic_a1', 'a', 'Superintendent / PIC', 'a1', true],
    ['pic_a2', 'a', 'Superintendent / PIC', 'a2', true],
    ['cash_a1', 'a', 'Cashier', 'a1', false],
    ['owner_b', 'b', 'Owner', null, true],
  ]
  const identity = app.identity!
  for (const [k, org, role, prem, mfa] of people) {
    const [u] = await owner`insert into users (organization_id, full_name) values (${ids[`org_${org}`]!}, ${k}) returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id)
      values (${ids[`org_${org}`]!}, ${u!.id}, ${role}, ${prem ? ids[`prem_${prem}`]! : null})`
    ids[`user_${k}`] = u!.id
    const r = await createStaffLogin(
      { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false },
      { organizationId: ids[`org_${org}`]!, userId: u!.id, staffNumber: k.replace('_', '-'), name: k, password: PW },
    )
    jars[k] = await session(r.login, mfa)
  }
  // pic_a2 is a credential verifier: a valid Pharmacist credential at a2 (recorded earlier).
  await credential('pic_a2', 'a2', 'Pharmacist')
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

/** A Verified credential, as the database owner records one that was verified earlier. */
async function credential(holder: string, premises: string, designation: string, exp = '2030-12-31') {
  const docId = randomUUID()
  await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${docId}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${ids.org_a! + '/' + docId}, ${ids[`user_${holder}`]!})`
  await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
    values (${ids.org_a!}, ${ids[`user_${holder}`]!}, ${ids[`prem_${premises}`]!}, ${designation}, ${'DEMO-' + holder + designation.length}, 'Fictional council (demo)', 'Verified', ${exp}::date, ${docId}, ${ids.user_owner_a!})`
}

const O = '/v1/organization'
const P = (p: string) => `${O}/premises/${ids[`prem_${p}`]}`
type Readiness = { ready: boolean; items: Array<{ key: string; ready: boolean; code: string | null; fix: string | null }>; sellingBlockers: Array<{ code: string }> }
const readiness = async (who: string, p: string) => (await call('GET', `${P(p)}/readiness`, { jar: jars[who]! })).json() as Readiness
const blockers = async (p: string) => (await readiness('owner_a', p)).sellingBlockers.map((b) => b.code)

async function uploadLicence(who: string, p: string, bytes = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(32)])) {
  return app.inject({
    method: 'POST',
    url: `${P(p)}/licence-evidence`,
    remoteAddress: `10.50.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
    headers: { origin: ORIGIN, 'content-type': 'application/pdf', cookie: [...jars[who]!].map(([k, v]) => `${k}=${v}`).join('; ') },
    payload: bytes,
  })
}
async function seenLicence(p: string) {
  const v = (await call('GET', P(p), { jar: jars.owner_a! })).json() as { licenceNumber: string; licenceExpiry: string; licenceEvidenceDocumentId: string }
  return { licenceNumber: v.licenceNumber, licenceExpiry: v.licenceExpiry, evidenceDocumentId: v.licenceEvidenceDocumentId }
}
const verifyLicence = async (who: string, p: string) => call('POST', `${P(p)}/licence/verify`, { jar: jars[who]!, body: await seenLicence(p) })

describe('AC-03: selling is switched on only when the premises is ready', () => {
  it('a new premises: every item is missing, each with what to do; switching selling on is refused with the reasons', async () => {
    const r = await readiness('gm_a1', 'a1')
    expect(r.ready).toBe(false)
    expect(r.items.map((i) => [i.key, i.code, i.fix])).toEqual([
      ['licence', 'licence_not_verified', 'attach_licence_evidence'],
      ['pic', 'pic_not_named', 'name_pic'],
      ['credential', 'pic_credential_missing', 'name_pic'],
      ['selling', 'selling_disabled', 'enable_selling'],
    ])
    const res = await call('POST', `${P('a1')}/selling/enable`, { jar: jars.gm_a1! })
    expect(res.statusCode).toBe(409)
    expect(res.json()).toMatchObject({ error: { code: 'premises_not_ready' } })
    expect((res.json() as { error: { reasons: Array<{ code: string }> } }).error.reasons.map((x) => x.code)).toEqual([
      'licence_not_verified',
      'pic_not_named',
      'pic_credential_missing',
    ])
  })

  it('with licence evidence pending verification, selling is still refused, with the reason (the guide\'s check), in Kiswahili too', async () => {
    expect((await call('PATCH', P('a1'), { jar: jars.owner_a!, body: { licenceNumber: 'DEMO-LIC-A1', licenceExpiry: expiry } })).statusCode).toBe(200)
    const up = await uploadLicence('gm_a1', 'a1')
    expect(up.statusCode).toBe(201)
    expect(up.json()).toMatchObject({ licenceStatus: 'Pending verification', sellingEnabled: false })
    const res = await app.inject({
      method: 'POST',
      url: `${P('a1')}/selling/enable`,
      headers: { origin: ORIGIN, 'accept-language': 'sw', cookie: [...jars.gm_a1!].map(([k, v]) => `${k}=${v}`).join('; ') },
    })
    expect(res.statusCode).toBe(409)
    const reasons = (res.json() as { error: { reasons: Array<{ code: string; message: string }> } }).error.reasons
    expect(reasons[0]).toEqual({ code: 'licence_not_verified', message: 'Leseni haijathibitishwa na mfamasia' })
    expect((await readiness('owner_a', 'a1')).items[0]).toMatchObject({ code: 'licence_not_verified', fix: 'verify_licence' })
  })

  it('a licence is verified by a credential verifier, as they saw it; not by an Owner, GM or a PIC without a credential', async () => {
    for (const who of ['owner_a', 'gm_a1', 'pic_a1']) expect((await verifyLicence(who, 'a1')).statusCode).toBe(403)
    const stale = { ...(await seenLicence('a1')), licenceNumber: 'SOMETHING-ELSE' }
    expect((await call('POST', `${P('a1')}/licence/verify`, { jar: jars.pic_a2!, body: stale })).json()).toMatchObject({ error: { code: 'licence_changed' } })
    const res = await verifyLicence('pic_a2', 'a1')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ licenceStatus: 'Verified', licenceVerifiedBy: ids.user_pic_a2 })
    expect(await blockers('a1')).toEqual(['pic_not_named', 'pic_credential_missing'])
  })

  it('the Owner names the PIC, who must hold the Superintendent / PIC role there', async () => {
    expect((await call('POST', `${P('a1')}/pic`, { jar: jars.gm_a1!, body: { userId: ids.user_pic_a1 } })).statusCode).toBe(403)
    expect((await call('POST', `${P('a1')}/pic`, { jar: jars.owner_a!, body: { userId: ids.user_cash_a1 } })).json()).toMatchObject({ error: { code: 'pic_role_required' } })
    expect((await call('POST', `${P('a1')}/pic`, { jar: jars.owner_a!, body: { userId: ids.user_pic_a2 } })).json()).toMatchObject({ error: { code: 'pic_role_required' } })
    const res = await call('POST', `${P('a1')}/pic`, { jar: jars.owner_a!, body: { userId: ids.user_pic_a1 } })
    expect(res.json()).toMatchObject({ picUserId: ids.user_pic_a1, picAssignment: 'pic_a1' })
    expect(await blockers('a1')).toEqual(['pic_credential_missing'])
  })

  it('only the named PIC\'s credential of the required designation counts: a Pharmacist at a retail pharmacy', async () => {
    await credential('cash_a1', 'a1', 'Pharmacist') // someone else's
    await credential('pic_a1', 'a1', 'Pharmaceutical Technologist') // wrong designation for retail
    expect(await blockers('a1')).toEqual(['pic_credential_missing'])
    await credential('pic_a1', 'a1', 'Pharmacist')
    expect(await blockers('a1')).toEqual([])
  })

  it('a Cashier or PIC cannot switch selling on; the premises\' GM can, and the counter gate then passes', async () => {
    for (const who of ['cash_a1', 'pic_a1']) expect((await call('POST', `${P('a1')}/selling/enable`, { jar: jars[who]! })).statusCode).toBe(403)
    const res = await call('POST', `${P('a1')}/selling/enable`, { jar: jars.gm_a1! })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ sellingEnabled: true, sellingChangedBy: ids.user_gm_a1 })
    expect(await readiness('owner_a', 'a1')).toMatchObject({ ready: true })
  })

  it('new licence evidence sends the licence back to verification and stops selling; the named PIC cannot verify their own premises\' licence', async () => {
    expect((await uploadLicence('owner_a', 'a1')).json()).toMatchObject({ licenceStatus: 'Pending verification', sellingEnabled: false })
    // pic_a1 is now a verifier (valid Pharmacist credential), but is a1's named PIC.
    expect((await verifyLicence('pic_a1', 'a1')).statusCode).toBe(403)
    expect((await verifyLicence('pic_a2', 'a1')).statusCode).toBe(200)
    expect((await call('POST', `${P('a1')}/selling/enable`, { jar: jars.owner_a! })).statusCode).toBe(200)
  })

  it('suspending the licence stops selling at once; switching off needs a reason', async () => {
    expect((await call('POST', `${P('a1')}/selling/disable`, { jar: jars.gm_a1!, body: {} })).statusCode).toBe(400)
    expect((await call('POST', `${P('a1')}/licence/suspend`, { jar: jars.gm_a1!, body: { reason: 'Inspection notice (demo)' } })).statusCode).toBe(403)
    const res = await call('POST', `${P('a1')}/licence/suspend`, { jar: jars.owner_a!, body: { reason: 'Inspection notice (demo)' } })
    expect(res.json()).toMatchObject({ licenceStatus: 'Expired / suspended', sellingEnabled: false })
    expect(await blockers('a1')).toEqual(['licence_not_verified'])
  })

  it('the database refuses selling at a premises that is not ready, even if the API skipped its check', async () => {
    await expect(
      withTenant(api, ids.org_a!, (t) => t`update premises set selling_enabled = true, selling_changed_by = ${ids.user_owner_a!} where id = ${ids.prem_a2!}`),
    ).rejects.toThrow(/not ready/)
    await expect(
      withTenant(api, ids.org_a!, (t) => t`update premises set licence_status = 'Verified', licence_verified_by = ${ids.user_pic_a2!} where id = ${ids.prem_a2!}`),
    ).rejects.toThrow(/verified with evidence/)
  })

  it('an ADDO accepts an ADDO Dispenser or higher as its PIC\'s credential', async () => {
    await call('POST', `${P('a2')}/pic`, { jar: jars.owner_a!, body: { userId: ids.user_pic_a2 } })
    expect(await blockers('a2')).toEqual(['licence_not_verified'])
  })

  it('another organization\'s premises is invisible; licence evidence is not served to a Cashier', async () => {
    expect((await call('GET', `${P('a1')}/readiness`, { jar: jars.owner_b! })).statusCode).toBe(404)
    expect((await call('POST', `${P('a1')}/selling/enable`, { jar: jars.owner_b! })).statusCode).toBe(404)
    expect((await call('GET', `${P('a1')}/licence-evidence`, { jar: jars.cash_a1! })).statusCode).toBe(403)
    const file = await call('GET', `${P('a1')}/licence-evidence`, { jar: jars.pic_a2! })
    expect(file.statusCode).toBe(200)
    expect(file.headers['x-content-type-options']).toBe('nosniff')
  })
})

describe('Compliance Register', () => {
  it('reminds of the licence renewal; obligations are added, overdue when past due, and completed once', async () => {
    // a1's licence was suspended above: a2 is used, after verifying its licence.
    await call('PATCH', P('a2'), { jar: jars.owner_a!, body: { licenceNumber: 'DEMO-LIC-A2', licenceExpiry: expiry } })
    await uploadLicence('owner_a', 'a2')
    expect((await verifyLicence('pic_a1', 'a2')).statusCode).toBe(200)
    const reg = (await call('GET', `${P('a2')}/obligations`, { jar: jars.pic_a2! })).json() as { reminders: Array<{ kind: string; state: string }> }
    expect(reg.reminders).toEqual([expect.objectContaining({ kind: 'Licence renewal', state: 'Upcoming' })])

    const add = await call('POST', `${P('a2')}/obligations`, { jar: jars.pic_a2!, body: { kind: 'Inspection', title: 'Annual inspection (demo)', dueOn: '2026-01-15' } })
    expect(add.statusCode).toBe(201)
    const o = add.json() as { id: string; state: string }
    expect(o.state).toBe('Overdue')
    const done = await call('POST', `${O}/obligations/${o.id}/complete`, { jar: jars.owner_a!, body: { note: 'Inspected (demo)' } })
    expect(done.json()).toMatchObject({ status: 'Done', state: 'Done', completedBy: ids.user_owner_a })
    expect((await call('POST', `${O}/obligations/${o.id}/complete`, { jar: jars.owner_a!, body: {} })).json()).toMatchObject({ error: { code: 'obligation_done' } })
  })

  it('a Cashier or a GM elsewhere cannot see or keep it; another organization cannot find an obligation', async () => {
    expect((await call('GET', `${P('a1')}/obligations`, { jar: jars.cash_a1! })).statusCode).toBe(403)
    expect((await call('POST', `${P('a2')}/obligations`, { jar: jars.gm_a1!, body: { kind: 'Other', title: 'X', dueOn: today } })).statusCode).toBe(403)
    const o = (await call('POST', `${P('a1')}/obligations`, { jar: jars.gm_a1!, body: { kind: 'Other', title: 'Fire safety check (demo)', dueOn: today } })).json() as { id: string; state: string }
    expect(o.state).toBe('Due soon')
    expect((await call('POST', `${O}/obligations/${o.id}/complete`, { jar: jars.owner_b!, body: {} })).statusCode).toBe(404)
  })

  it('the named PIC must stay in post: an ended PIC role or a suspension stops the gate and refuses switching on (reviews of Step 1.6)', async () => {
    // a2: licence verified above, pic_a2 named, a valid Pharmacist credential at a2.
    expect((await call('POST', `${P('a2')}/selling/enable`, { jar: jars.owner_a! })).statusCode).toBe(200)
    expect(await readiness('owner_a', 'a2')).toMatchObject({ ready: true })

    // The PIC role ended yesterday (the Owner's ending it, as the database records it).
    await owner`update role_assignments set effective_to = app_business_day() - 1 where user_id = ${ids.user_pic_a2!}`
    const r = await readiness('owner_a', 'a2')
    expect(r.ready).toBe(false)
    expect(r.items[1]).toMatchObject({ key: 'pic', code: 'pic_not_in_post', fix: 'name_pic' })
    expect(await call('POST', `${P('a2')}/selling/disable`, { jar: jars.owner_a!, body: { reason: 'PIC left (demo)' } })).toMatchObject({ statusCode: 200 })
    const refused = await call('POST', `${P('a2')}/selling/enable`, { jar: jars.owner_a! })
    expect(refused.statusCode).toBe(409)
    expect((refused.json() as { error: { reasons: Array<{ code: string }> } }).error.reasons.map((x) => x.code)).toEqual(['pic_not_in_post'])
    await owner`update role_assignments set effective_to = null where user_id = ${ids.user_pic_a2!}`

    // Suspended.
    await owner`update users set status = 'Suspended' where id = ${ids.user_pic_a2!}`
    expect(await blockers('a2')).toEqual(['pic_not_in_post'])
    await owner`update users set status = 'Active' where id = ${ids.user_pic_a2!}`
    expect(await blockers('a2')).toEqual([])
  })

  it('every change is in the audit chain, which verifies', async () => {
    const actions = (await owner`select action from audit_events where organization_id = ${ids.org_a!}`).map((r) => r.action as string)
    for (const a of ['premises.licence_evidence_attached', 'premises.licence_verified', 'premises.pic_named', 'premises.selling_enabled', 'premises.licence_suspended', 'premises.licence_evidence_viewed', 'compliance_obligation.added', 'compliance_obligation.completed'])
      expect(actions).toContain(a)
    expect(await withTenant(api, ids.org_a!, (t) => verifyAuditChain(t, ids.org_a!))).toMatchObject({ ok: true, length: actions.length })
  })
})
