/**
 * Database-level guarantees for professional credentials and evidence documents (migration 0012,
 * Step 1.5 PR B, AC-04). Needs a real Postgres: DATABASE_URL (migration owner), migrations applied.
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
apiUrl.username = 'hola_api_creddb'
apiUrl.password = 'hola_api_creddb_pw'
let api: postgres.Sql
const ids: Record<string, string> = {}
const SHA = 'a'.repeat(64)

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = postgres(apiUrl.toString(), { max: 1, onnotice: () => {} })
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Credentials db ' + org}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'C' + randomUUID().slice(0, 6)}, 'P', 'Retail Pharmacy') returning id`
    const [holder] = await owner`insert into users (organization_id, full_name) values (${o!.id}, 'Holder (demo)') returning id`
    const [verifier] = await owner`insert into users (organization_id, full_name) values (${o!.id}, 'Verifier (demo)') returning id`
    Object.assign(ids, { [`org_${org}`]: o!.id, [`prem_${org}`]: p!.id, [`holder_${org}`]: holder!.id, [`verifier_${org}`]: verifier!.id })
  }
})

afterAll(async () => {
  await api.end()
  await owner.end()
})

const as = (org: 'a' | 'b') => <T>(work: (tx: postgres.TransactionSql) => Promise<T>) => withTenant(api, ids[`org_${org}`]!, work)
const asA = as('a')

async function doc(org: 'a' | 'b' = 'a', uploader = ids[`holder_${org}`]!): Promise<string> {
  const id = randomUUID()
  await as(org)((tx) => tx`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${id}, ${ids[`org_${org}`]!}, 'Credential evidence', 'application/pdf', 10, ${SHA}, ${ids[`org_${org}`]! + '/' + id}, ${uploader})`)
  return id
}

async function credential(evidence: string | null = null): Promise<string> {
  const [c] = await asA((tx) => tx`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, expiry, evidence_document_id)
    values (${ids.org_a!}, ${ids.holder_a!}, ${ids.prem_a!}, 'Pharmacist', ${'DEMO-' + randomUUID().slice(0, 6)}, 'Fictional council (demo)', '2030-12-31', ${evidence}) returning id, status`)
  expect(c!.status).toBe('Pending verification')
  return c!.id as string
}

const row = async (id: string) =>
  (await owner`select status, verified_by, verified_at is not null as has_time from professional_credentials where id = ${id}`)[0]

describe('documents are append-only and stay in their organization', () => {
  it('the API cannot change or delete a document, nor point one at another organization\'s file', async () => {
    const d = await doc()
    await expect(asA((tx) => tx`update documents set sha256 = ${'b'.repeat(64)} where id = ${d}`)).rejects.toThrow(/permission denied/)
    await expect(asA((tx) => tx`delete from documents where id = ${d}`)).rejects.toThrow(/permission denied/)
    const id = randomUUID()
    await expect(asA((tx) => tx`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
      values (${id}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${SHA}, ${ids.org_b! + '/' + id}, ${ids.holder_a!})`)).rejects.toThrow(/check constraint/)
    await expect(asA((tx) => tx`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
      values (${id}, ${ids.org_a!}, 'Credential evidence', 'text/html', 10, ${SHA}, ${ids.org_a! + '/' + id}, ${ids.holder_a!})`)).rejects.toThrow(/check constraint/)
    expect(await as('b')((tx) => tx`select id from documents where id = ${d}`)).toEqual([])
  })
})

describe('credentials (AC-04)', () => {
  it('a new credential is Pending; the API cannot set its status, verifier time, holder or premises at creation', async () => {
    await credential()
    await expect(asA((tx) => tx`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, expiry, verified_at)
      values (${ids.org_a!}, ${ids.holder_a!}, ${ids.prem_a!}, 'Pharmacist', 'X', 'Y', '2030-12-31', now())`)).rejects.toThrow(/permission denied/)
  })

  it('only listed designations', async () => {
    await expect(asA((tx) => tx`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, expiry)
      values (${ids.org_a!}, ${ids.holder_a!}, ${ids.prem_a!}, 'Cashier', 'X', 'Y', '2030-12-31')`)).rejects.toThrow(/professional_credentials_designation/)
  })

  it('Verified needs a verifier who is not the holder, and evidence; the time is the server\'s', async () => {
    const bare = await credential()
    await expect(asA((tx) => tx`update professional_credentials set status = 'Verified', verified_by = ${ids.verifier_a!} where id = ${bare}`)).rejects.toThrow(/verified_complete/)
    const id = await credential(await doc())
    await expect(asA((tx) => tx`update professional_credentials set status = 'Verified', verified_by = ${ids.holder_a!} where id = ${id}`)).rejects.toThrow(/not_self_verified/)
    await asA((tx) => tx`update professional_credentials set status = 'Verified', verified_by = ${ids.verifier_a!} where id = ${id}`)
    expect(await row(id)).toEqual({ status: 'Verified', verified_by: ids.verifier_a, has_time: true })
  })

  it('changed details send a Verified credential back to Pending, on every path', async () => {
    const id = await credential(await doc())
    await asA((tx) => tx`update professional_credentials set status = 'Verified', verified_by = ${ids.verifier_a!} where id = ${id}`)
    await asA((tx) => tx`update professional_credentials set expiry = '2031-01-31' where id = ${id}`)
    expect(await row(id)).toEqual({ status: 'Pending verification', verified_by: null, has_time: false })
    await asA((tx) => tx`update professional_credentials set status = 'Verified', verified_by = ${ids.verifier_a!} where id = ${id}`)
    await owner`update professional_credentials set registration_number = 'CHANGED' where id = ${id}`
    expect((await row(id))!.status).toBe('Pending verification')
  })

  it('holder and premises never change; a suspension is final through the API', async () => {
    const id = await credential(await doc())
    await expect(asA((tx) => tx`update professional_credentials set user_id = ${ids.verifier_a!} where id = ${id}`)).rejects.toThrow(/permission denied/)
    await asA((tx) => tx`update professional_credentials set status = 'Verified', verified_by = ${ids.verifier_a!} where id = ${id}`)
    await asA((tx) => tx`update professional_credentials set status = 'Suspended' where id = ${id}`)
    expect(await row(id)).toEqual({ status: 'Suspended', verified_by: ids.verifier_a, has_time: true })
    await expect(asA((tx) => tx`update professional_credentials set status = 'Pending verification' where id = ${id}`)).rejects.toThrow(/suspended credential/)
    await expect(asA((tx) => tx`update professional_credentials set status = 'Verified' where id = ${id}`)).rejects.toThrow(/suspended credential/)
    // 0013: not even its details.
    await expect(asA((tx) => tx`update professional_credentials set expiry = '2035-12-31' where id = ${id}`)).rejects.toThrow(/suspended credential/)
    await expect(asA((tx) => tx`update professional_credentials set evidence_document_id = null where id = ${id}`)).rejects.toThrow(/suspended credential/)
  })

  it('holder, premises, verifier and evidence must belong to the organization; one document is evidence once', async () => {
    await expect(asA((tx) => tx`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, expiry)
      values (${ids.org_a!}, ${ids.holder_b!}, ${ids.prem_a!}, 'Pharmacist', 'X', 'Y', '2030-12-31')`)).rejects.toThrow(/another organization/)
    await expect(asA((tx) => tx`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, expiry)
      values (${ids.org_a!}, ${ids.holder_a!}, ${ids.prem_b!}, 'Pharmacist', 'X', 'Y', '2030-12-31')`)).rejects.toThrow(/another organization/)
    const bDoc = await doc('b')
    await expect(credential(bDoc)).rejects.toThrow(/another organization/)
    const id = await credential(await doc())
    await expect(asA((tx) => tx`update professional_credentials set verified_by = ${ids.verifier_b!}, status = 'Verified' where id = ${id}`)).rejects.toThrow(/another organization/)
    const shared = await doc()
    await credential(shared)
    await expect(credential(shared)).rejects.toThrow(/professional_credentials_evidence_unique/)
  })

  it('the API cannot delete a credential, and another organization cannot see it', async () => {
    const id = await credential()
    await expect(asA((tx) => tx`delete from professional_credentials where id = ${id}`)).rejects.toThrow(/permission denied/)
    expect(await as('b')((tx) => tx`select id from professional_credentials where id = ${id}`)).toEqual([])
  })
})
