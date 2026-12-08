/**
 * Database-level guarantees for premises activation and the Compliance Register (migrations 0014–0015,
 * Step 1.6, AC-03). The API checks who may act; these hold even if it skipped a check.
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
apiUrl.username = 'hola_api_activationdbtest'
apiUrl.password = 'hola_api_activationdbtest_pw'
let api: postgres.Sql
const ids: Record<string, string> = {}

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = postgres(apiUrl.toString(), { max: 1, onnotice: () => {} })
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Activation db ' + org}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'A' + randomUUID().slice(0, 6)}, 'P', 'Retail Pharmacy') returning id`
    Object.assign(ids, { [`org_${org}`]: o!.id, [`prem_${org}`]: p!.id })
    for (const [k, role] of [['pic', 'Superintendent / PIC'], ['verifier', 'Superintendent / PIC'], ['cashier', 'Cashier']] as const) {
      const [u] = await owner`insert into users (organization_id, full_name) values (${o!.id}, ${k}) returning id`
      await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${o!.id}, ${u!.id}, ${role}, ${p!.id})`
      ids[`${k}_${org}`] = u!.id
    }
    const doc = randomUUID()
    await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
      values (${doc}, ${o!.id}, 'Licence evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${o!.id + '/' + doc}, ${ids[`pic_${org}`]!})`
    ids[`doc_${org}`] = doc
  }
})

afterAll(async () => {
  await api.end()
  await owner.end()
})

const asA = <T>(work: (tx: postgres.TransactionSql) => Promise<T>) => withTenant(api, ids.org_a!, work)
const row = async () =>
  (await owner`select licence_status::text as licence_status, selling_enabled, licence_verified_by, licence_verified_at, selling_changed_at
    from premises where id = ${ids.prem_a!}`)[0]!

describe('premises activation in the database (0014, 0015)', () => {
  it('names and evidence must belong to the organization; the named PIC holds the PIC role there', async () => {
    await expect(asA((t) => t`update premises set pic_user_id = ${ids.pic_b!} where id = ${ids.prem_a!}`)).rejects.toThrow(/another organization/)
    await expect(asA((t) => t`update premises set licence_evidence_document_id = ${ids.doc_b!} where id = ${ids.prem_a!}`)).rejects.toThrow(/another organization/)
    await expect(asA((t) => t`update premises set pic_user_id = ${ids.cashier_a!} where id = ${ids.prem_a!}`)).rejects.toThrow(/Superintendent \/ PIC role/)
    await asA((t) => t`update premises set pic_user_id = ${ids.pic_a!} where id = ${ids.prem_a!}`)
  })

  it('a licence is Verified only with evidence, a number, a future expiry and a verifier who is not the named PIC', async () => {
    await expect(asA((t) => t`update premises set licence_status = 'Verified', licence_verified_by = ${ids.verifier_a!} where id = ${ids.prem_a!}`)).rejects.toThrow(/verified with evidence/)
    await owner`update premises set licence_number = 'DEMO-LIC', licence_expiry = app_business_day() + 365 where id = ${ids.prem_a!}`
    await asA((t) => t`update premises set licence_evidence_document_id = ${ids.doc_a!}, licence_status = 'Pending verification' where id = ${ids.prem_a!}`)
    await expect(asA((t) => t`update premises set licence_status = 'Verified', licence_verified_by = ${ids.pic_a!} where id = ${ids.prem_a!}`)).rejects.toThrow(/cannot verify their own/)
    await asA((t) => t`update premises set licence_status = 'Verified', licence_verified_by = ${ids.verifier_a!} where id = ${ids.prem_a!}`)
    expect(await row()).toMatchObject({ licence_status: 'Verified', licence_verified_by: ids.verifier_a, selling_enabled: false })
    expect((await row()).licence_verified_at).toBeInstanceOf(Date)
  })

  it('selling is refused, not silently ignored, until the PIC holds a valid Pharmacist credential there; it names who', async () => {
    await expect(asA((t) => t`update premises set selling_enabled = true, selling_changed_by = ${ids.verifier_a!} where id = ${ids.prem_a!}`)).rejects.toThrow(/not ready/)
    const doc = randomUUID()
    await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
      values (${doc}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${ids.org_a! + '/' + doc}, ${ids.pic_a!})`
    await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
      values (${ids.org_a!}, ${ids.pic_a!}, ${ids.prem_a!}, 'Pharmacist', 'DEMO-ACT-1', 'Fictional council (demo)', 'Verified', app_business_day() + 365, ${doc}, ${ids.verifier_a!})`
    await expect(asA((t) => t`update premises set selling_enabled = true where id = ${ids.prem_a!}`)).rejects.toThrow(/not ready/)
    // The named PIC must still be in post (0016): not suspended, still holding the PIC role here.
    await owner`update users set status = 'Suspended' where id = ${ids.pic_a!}`
    await expect(asA((t) => t`update premises set selling_enabled = true, selling_changed_by = ${ids.verifier_a!} where id = ${ids.prem_a!}`)).rejects.toThrow(/not ready/)
    await owner`update users set status = 'Active' where id = ${ids.pic_a!}`
    await owner`update role_assignments set effective_to = app_business_day() - 1 where user_id = ${ids.pic_a!}`
    await expect(asA((t) => t`update premises set selling_enabled = true, selling_changed_by = ${ids.verifier_a!} where id = ${ids.prem_a!}`)).rejects.toThrow(/not ready/)
    await owner`update role_assignments set effective_to = null where user_id = ${ids.pic_a!}`
    await asA((t) => t`update premises set selling_enabled = true, selling_changed_by = ${ids.verifier_a!} where id = ${ids.prem_a!}`)
    expect(await row()).toMatchObject({ selling_enabled: true })
    expect((await row()).selling_changed_at).toBeInstanceOf(Date)
  })

  it('naming the licence\'s verifier as PIC sends the licence back to verification; selling stops and names nobody (0016)', async () => {
    await asA((t) => t`update premises set pic_user_id = ${ids.verifier_a!} where id = ${ids.prem_a!}`)
    expect(await row()).toMatchObject({ licence_status: 'Pending verification', licence_verified_by: null, selling_enabled: false })
    const [p] = await owner`select selling_changed_by from premises where id = ${ids.prem_a!}`
    expect(p!.selling_changed_by).toBeNull()
    await asA((t) => t`update premises set pic_user_id = ${ids.pic_a!} where id = ${ids.prem_a!}`)
  })

  it('new licence evidence sends a verified licence back to verification and switches selling off', async () => {
    await asA((t) => t`update premises set licence_status = 'Verified', licence_verified_by = ${ids.verifier_a!} where id = ${ids.prem_a!}`)
    await asA((t) => t`update premises set selling_enabled = true, selling_changed_by = ${ids.verifier_a!} where id = ${ids.prem_a!}`)
    const doc = randomUUID()
    await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
      values (${doc}, ${ids.org_a!}, 'Licence evidence', 'application/pdf', 10, ${'1'.repeat(64)}, ${ids.org_a! + '/' + doc}, ${ids.pic_a!})`
    await asA((t) => t`update premises set licence_evidence_document_id = ${doc} where id = ${ids.prem_a!}`)
    expect(await row()).toMatchObject({ licence_status: 'Pending verification', selling_enabled: false, licence_verified_by: null, licence_verified_at: null })
  })

  it('switching selling on with an unverified licence is refused even outside the API', async () => {
    await expect(owner`update premises set selling_enabled = true where id = ${ids.prem_a!}`).rejects.toThrow(/not ready/)
  })
})

describe('Compliance Register in the database (0014)', () => {
  it('another organization\'s rows are invisible; obligations start Open and a completed one is final', async () => {
    await expect(asA((t) => t`insert into compliance_obligations (organization_id, premises_id, kind, title, due_on, created_by)
      values (${ids.org_a!}, ${ids.prem_b!}, 'Other', 'X', '2027-01-01', ${ids.pic_a!})`)).rejects.toThrow()
    await expect(asA((t) => t`insert into compliance_obligations (organization_id, premises_id, kind, title, due_on, created_by, status)
      values (${ids.org_a!}, ${ids.prem_a!}, 'Other', 'X', '2027-01-01', ${ids.pic_a!}, 'Done')`)).rejects.toThrow(/permission denied/)
    const [o] = await asA((t) => t`insert into compliance_obligations (organization_id, premises_id, kind, title, due_on, created_by)
      values (${ids.org_a!}, ${ids.prem_a!}, 'Inspection', 'Annual inspection (demo)', '2027-01-01', ${ids.pic_a!}) returning id, status`)
    expect(o!.status).toBe('Open')
    expect(await withTenant(api, ids.org_b!, (t) => t`select id from compliance_obligations where id = ${o!.id}`)).toEqual([])
    await expect(asA((t) => t`update compliance_obligations set status = 'Done' where id = ${o!.id}`)).rejects.toThrow(/compliance_obligations_check/)
    await asA((t) => t`update compliance_obligations set status = 'Done', completed_by = ${ids.verifier_a!} where id = ${o!.id}`)
    await expect(asA((t) => t`update compliance_obligations set note = 'later' where id = ${o!.id}`)).rejects.toThrow(/cannot be changed/)
    await expect(asA((t) => t`delete from compliance_obligations where id = ${o!.id}`)).rejects.toThrow(/permission denied/)
  })
})
