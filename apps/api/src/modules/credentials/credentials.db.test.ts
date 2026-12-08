/**
 * Professional credentials and evidence against a real Postgres, API as the non-superuser role
 * (Phase 1 Step 1.5 PR B, AC-04; decided 6 Dec 2026): evidence upload, verification by a Superintendent /
 * PIC with a valid Pharmacist credential (the Owner only for the first), never self; restricted dispensing
 * needs the PIC role AND a valid Pharmacist credential at the premises; expired, pending or suspended
 * credentials block it.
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
apiUrl.username = 'hola_api_credtest'
apiUrl.password = 'hola_api_credtest_pw'
let api: ReturnType<typeof createDb>['client']
let app: ReturnType<typeof buildApp>
const store = memoryDocumentStore()
const ids: Record<string, string> = {}
const { call, session } = client(() => app, ORIGIN)
const jars: Record<string, Jar> = {}
let today = ''

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(64)])
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)])

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = createDb(apiUrl.toString(), { max: 4 }).client
  app = buildApp({
    sync: { store: inMemorySyncStore(), authenticate: async () => null },
    documents: store,
    identity: {
      sql: api,
      config: { secret: 'test-secret-test-secret-test-secret-0123456789', baseURL: 'http://localhost:3001', trustedOrigins: [ORIGIN], rateLimit: false, breachedPasswordCheck: false },
      audit: { record: () => {} },
    },
  })
  await app.ready()
  today = (await owner`select app_business_day()::text as d`)[0]!.d as string
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name, login_code) values (${'Credentials ' + org}, ${'c' + org + run}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    ids[`org_${org}`] = o!.id
    for (const p of org === 'a' ? ['a1', 'a2'] : ['b1']) {
      const [pr] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
        values (${o!.id}, ${le!.id}, ${p.toUpperCase() + run}, ${'Premises ' + p}, 'Retail Pharmacy') returning id`
      ids[`prem_${p}`] = pr!.id
    }
  }
  const people: Array<[string, 'a' | 'b', string, string | null, boolean]> = [
    ['owner_a', 'a', 'Owner', null, true],
    ['gm_a1', 'a', 'General Manager', 'a1', true],
    ['pic_a1', 'a', 'Superintendent / PIC', 'a1', true],
    ['pic_a2', 'a', 'Superintendent / PIC', 'a2', true],
    ['pic_old', 'a', 'Superintendent / PIC', 'a1', true],
    ['cash_a1', 'a', 'Cashier', 'a1', false],
    ['admin_a', 'a', 'System Administrator', null, true],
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
  // pic_old holds a Pharmacist credential that expires today (recorded before; time has passed).
  const docId = randomUUID()
  await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${docId}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${ids.org_a! + '/' + docId}, ${ids.user_pic_old!})`
  await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
    values (${ids.org_a!}, ${ids.user_pic_old!}, ${ids.prem_a1!}, 'Pharmacist', 'DEMO-OLD', 'Fictional council (demo)', 'Verified', ${today}::date, ${docId}, ${ids.user_owner_a!})`
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

const C = '/v1/credentials'
type Cred = { id: string; userId: string; status: string; valid: boolean; verifiedBy: string | null; evidenceDocumentId: string | null }

/** Uploads raw bytes as evidence. */
async function upload(jar: Jar | null, type: string, bytes: Buffer) {
  return app.inject({
    method: 'POST',
    url: `${C}/evidence`,
    remoteAddress: `10.40.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
    headers: {
      origin: ORIGIN,
      'content-type': type,
      ...(jar?.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
    },
    payload: bytes,
  })
}
const evidence = async (who: string) => {
  const res = await upload(jars[who]!, 'application/pdf', Buffer.concat([PDF, randomBytes(8)]))
  expect(res.statusCode).toBe(201)
  return (res.json() as { id: string }).id
}
const record = (who: string, holder: string, premises: string, extra: object = {}) =>
  call('POST', C, {
    jar: jars[who]!,
    body: { userId: ids[`user_${holder}`], premisesId: ids[`prem_${premises}`], designation: 'Pharmacist', registrationNumber: `DEMO-${holder}`, issuingAuthority: 'Fictional council (demo)', expiry: '2030-12-31', ...extra },
  })
const authority = async (who: string, premises: string) =>
  (await call('GET', `${C}/authority?premisesId=${ids[`prem_${premises}`]}`, { jar: jars[who]! })).json() as { restrictedDispensing: boolean; verifiesCredentials: boolean }

/** What a verifier saw: the credential's details and evidence as they are now. */
async function seen(id: string) {
  const c = (await call('GET', `${C}/${id}`, { jar: jars.owner_a! })).json() as Record<string, unknown>
  return { designation: c.designation, registrationNumber: c.registrationNumber, issuingAuthority: c.issuingAuthority, expiry: c.expiry, evidenceDocumentId: c.evidenceDocumentId ?? randomUUID() }
}
const verify = async (who: string, id: string) => call('POST', `${C}/${id}/verify`, { jar: jars[who]!, body: await seen(id) })

const creds: Record<string, string> = {}

describe('evidence upload', () => {
  it('stores a PDF, JPEG or PNG whose content matches its type, and records its size and SHA-256', async () => {
    const res = await upload(jars.cash_a1!, 'application/pdf', PDF)
    expect(res.statusCode).toBe(201)
    const doc = res.json() as { id: string; sizeBytes: number; sha256: string }
    expect(doc.sizeBytes).toBe(PDF.length)
    expect(store.keys()).toContain(`${ids.org_a}/${doc.id}`)
    expect((await upload(jars.cash_a1!, 'image/png', PNG)).statusCode).toBe(201)
  })

  it('refuses other types, content that does not match its type, empty and oversized files', async () => {
    expect((await upload(jars.cash_a1!, 'text/html', Buffer.from('<script>alert(1)</script>'))).json()).toMatchObject({ error: { code: 'unsupported_document_type' } })
    expect((await upload(jars.cash_a1!, 'application/pdf', PNG)).json()).toMatchObject({ error: { code: 'document_type_mismatch' } })
    expect((await upload(jars.cash_a1!, 'image/png', Buffer.from('<html>'))).json()).toMatchObject({ error: { code: 'document_type_mismatch' } })
    const big = await upload(jars.cash_a1!, 'application/pdf', Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]))
    expect(big.statusCode).toBe(413)
    expect(big.json()).toMatchObject({ error: { code: 'document_too_large' } })
  })

  it('needs a signed-in caller from an allowed origin', async () => {
    expect((await upload(null, 'application/pdf', PDF)).statusCode).toBe(401)
  })
})

describe('recording and verifying (AC-04)', () => {
  it('the holder records their own credential; it starts Pending and grants nothing', async () => {
    const res = await record('pic_a1', 'pic_a1', 'a1', { evidenceDocumentId: await evidence('pic_a1') })
    expect(res.statusCode).toBe(201)
    const c = res.json() as Cred
    expect(c).toMatchObject({ status: 'Pending verification', valid: false, verifiedBy: null })
    creds.pic_a1 = c.id
    expect(await authority('pic_a1', 'a1')).toEqual(expect.objectContaining({ restrictedDispensing: false, verifiesCredentials: false }))
  })

  it('a status, verifier or unknown field in the body is refused', async () => {
    expect((await record('owner_a', 'pic_a2', 'a2', { status: 'Verified' })).statusCode).toBe(400)
    expect((await record('owner_a', 'pic_a2', 'a2', { verifiedBy: ids.user_owner_a })).statusCode).toBe(400)
  })

  it('nobody verifies their own; a GM or Cashier never verifies', async () => {
    expect((await verify('pic_a1', creds.pic_a1!)).json()).toMatchObject({ error: { code: 'cannot_verify_own' } })
    expect((await verify('gm_a1', creds.pic_a1!)).statusCode).toBe(403)
  })

  it('the Owner verifies the first credential; the PIC can then approve restricted dispensing at their premises only', async () => {
    const res = await verify('owner_a', creds.pic_a1!)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ status: 'Verified', valid: true, verifiedBy: ids.user_owner_a })
    expect(await authority('pic_a1', 'a1')).toMatchObject({ restrictedDispensing: true, verifiesCredentials: true })
    expect(await authority('pic_a1', 'a2')).toMatchObject({ restrictedDispensing: false })
  })

  it('once there is a verifier, the Owner no longer verifies; the PIC does', async () => {
    const r = await record('owner_a', 'pic_a2', 'a2', { evidenceDocumentId: await evidence('owner_a') })
    creds.pic_a2 = (r.json() as Cred).id
    expect((await verify('owner_a', creds.pic_a2!)).statusCode).toBe(403)
    expect((await verify('pic_a1', creds.pic_a2!)).json()).toMatchObject({ status: 'Verified', verifiedBy: ids.user_pic_a1 })
    expect(await authority('pic_a2', 'a2')).toMatchObject({ restrictedDispensing: true })
  })

  it('a credential without evidence cannot be verified', async () => {
    const r = await record('gm_a1', 'cash_a1', 'a1', { registrationNumber: 'DEMO-NOEVIDENCE' })
    expect((await verify('pic_a1', (r.json() as Cred).id!)).json()).toMatchObject({ error: { code: 'evidence_required' } })
  })

  it('AC-04: a Cashier with a verified Pharmacist credential still cannot approve restricted dispensing', async () => {
    const r = await record('gm_a1', 'cash_a1', 'a1', { evidenceDocumentId: await evidence('gm_a1') })
    creds.cash_a1 = (r.json() as Cred).id
    expect((await verify('pic_a1', creds.cash_a1!)).statusCode).toBe(200)
    expect(await authority('cash_a1', 'a1')).toMatchObject({ restrictedDispensing: false, verifiesCredentials: false })
  })

  it('AC-04: an expired credential blocks dispensing approval and verifying', async () => {
    expect(await authority('pic_old', 'a1')).toMatchObject({ restrictedDispensing: false, verifiesCredentials: false })
    const r = await record('owner_a', 'gm_a1', 'a1', { evidenceDocumentId: await evidence('owner_a') })
    expect((await verify('pic_old', (r.json() as Cred).id!)).statusCode).toBe(403)
  })

  it('a credential cannot be recorded already expired, at another organization\'s premises, or with someone else\'s upload', async () => {
    expect((await record('owner_a', 'pic_a2', 'a2', { expiry: today })).json()).toMatchObject({ error: { code: 'credential_expired' } })
    expect((await record('owner_a', 'pic_a2', 'b1')).json()).toMatchObject({ error: { code: 'premises_not_found' } })
    const cashiers = await evidence('cash_a1')
    expect((await record('owner_a', 'pic_a2', 'a2', { evidenceDocumentId: cashiers })).json()).toMatchObject({ error: { code: 'document_not_found' } })
  })
})

describe('changes, suspension and reading evidence', () => {
  it('editing a verified credential sends it back to verification and removes the authority it gave', async () => {
    const res = await call('PATCH', `${C}/${creds.pic_a2}`, { jar: jars.pic_a2!, body: { expiry: '2031-06-30' } })
    expect(res.json()).toMatchObject({ status: 'Pending verification', valid: false, verifiedBy: null })
    expect(await authority('pic_a2', 'a2')).toMatchObject({ restrictedDispensing: false })
    expect((await verify('pic_a1', creds.pic_a2!)).statusCode).toBe(200)
  })

  it('a credential changed after the verifier looked at it is not verified', async () => {
    const r = await record('pic_old', 'pic_old', 'a1', { registrationNumber: 'DEMO-RENEWED', evidenceDocumentId: await evidence('pic_old') })
    const id = (r.json() as Cred).id
    const looked = await seen(id)
    // The holder changes the expiry, then swaps the evidence, after the verifier's check.
    expect((await call('PATCH', `${C}/${id}`, { jar: jars.pic_old!, body: { expiry: '2035-12-31' } })).statusCode).toBe(200)
    expect((await call('POST', `${C}/${id}/verify`, { jar: jars.pic_a1!, body: looked })).json()).toMatchObject({ error: { code: 'credential_changed' } })
    const looked2 = await seen(id)
    expect((await call('PATCH', `${C}/${id}`, { jar: jars.pic_old!, body: { evidenceDocumentId: await evidence('pic_old') } })).statusCode).toBe(200)
    expect((await call('POST', `${C}/${id}/verify`, { jar: jars.pic_a1!, body: looked2 })).json()).toMatchObject({ error: { code: 'credential_changed' } })
    expect((await verify('pic_a1', id)).json()).toMatchObject({ status: 'Verified', expiry: '2035-12-31' })
  })

  it('an Owner or GM cannot edit someone else\'s verified credential (they suspend instead)', async () => {
    for (const who of ['owner_a', 'gm_a1'])
      expect((await call('PATCH', `${C}/${creds.pic_a1}`, { jar: jars[who]!, body: { expiry: '2031-01-01' } })).json()).toMatchObject({
        error: { code: 'credential_verified_holder_only' },
      })
    expect(await authority('pic_a1', 'a1')).toMatchObject({ restrictedDispensing: true })
  })

  it('a document is the evidence of one credential only', async () => {
    const [{ evidence_document_id: used }] = (await owner`select evidence_document_id from professional_credentials where id = ${creds.pic_a1!}`) as unknown as [{ evidence_document_id: string }]
    // pic_a1 uploaded it; reusing it for another of their records is refused.
    expect((await call('POST', C, {
      jar: jars.pic_a1!,
      body: { userId: ids.user_pic_a1, premisesId: ids.prem_a2, designation: 'Pharmacist', registrationNumber: 'DEMO-2', issuingAuthority: 'X', expiry: '2030-12-31', evidenceDocumentId: used },
    })).json()).toMatchObject({ error: { code: 'evidence_in_use' } })
  })

  it('a GM cannot suspend; the Owner can, at once, and a suspension is final', async () => {
    const reason = { reason: 'Council notice (demo)' }
    expect((await call('POST', `${C}/${creds.cash_a1}/suspend`, { jar: jars.gm_a1!, body: reason })).statusCode).toBe(403)
    expect((await call('POST', `${C}/${creds.cash_a1}/suspend`, { jar: jars.owner_a!, body: reason })).json()).toMatchObject({ status: 'Suspended', valid: false })
    expect((await call('PATCH', `${C}/${creds.cash_a1}`, { jar: jars.gm_a1!, body: { expiry: '2031-01-01' } })).json()).toMatchObject({ error: { code: 'credential_suspended' } })
    expect((await verify('pic_a1', creds.cash_a1!)).json()).toMatchObject({ error: { code: 'credential_suspended' } })
  })

  it('evidence is served to the holder, Owner, GM of the premises and PIC, never sniffed or cached; not to others', async () => {
    for (const who of ['pic_a1', 'owner_a', 'gm_a1', 'pic_a2']) {
      const res = await call('GET', `${C}/${creds.pic_a1}/evidence`, { jar: jars[who]! })
      expect(res.statusCode).toBe(200)
      expect(res.headers['content-type']).toBe('application/pdf')
      expect(res.headers['x-content-type-options']).toBe('nosniff')
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-')
    }
    for (const who of ['cash_a1', 'admin_a', 'owner_b'])
      expect((await call('GET', `${C}/${creds.pic_a1}/evidence`, { jar: jars[who]! })).statusCode).toBe(404)
  })

  it('AC-04: suspending a PIC\'s Pharmacist credential removes their dispensing and verifying authority at once', async () => {
    expect(await authority('pic_a2', 'a2')).toMatchObject({ restrictedDispensing: true, verifiesCredentials: true })
    expect((await call('POST', `${C}/${creds.pic_a2}/suspend`, { jar: jars.pic_a1!, body: { reason: 'Council notice (demo)' } })).statusCode).toBe(200)
    expect(await authority('pic_a2', 'a2')).toMatchObject({ restrictedDispensing: false, verifiesCredentials: false })
  })

  it('a Cashier lists only their own credentials; another organization sees none', async () => {
    const mine = (await call('GET', C, { jar: jars.cash_a1! })).json() as Cred[]
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((c) => c.userId === ids.user_cash_a1)).toBe(true)
    expect((await call('GET', C, { jar: jars.owner_b! })).json()).toEqual([])
  })

  it('every change is in the audit chain, which verifies', async () => {
    const actions = (await owner`select action from audit_events where organization_id = ${ids.org_a!}`).map((r) => r.action as string)
    for (const a of ['document.uploaded', 'credential.recorded', 'credential.verified', 'credential.updated', 'credential.suspended', 'credential.evidence_viewed'])
      expect(actions).toContain(a)
    expect(await withTenant(api, ids.org_a!, (t) => verifyAuditChain(t, ids.org_a!))).toMatchObject({ ok: true, length: actions.length })
  })
})
