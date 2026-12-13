/**
 * Database-level guarantees for a pharmacist's authorization of prescription and controlled medicines in a
 * premises' range (migration 0022, Phase 2 Step 2.3 PR C, decided 8 Dec 2026, provisional; V2.1 §17, AC-31). The
 * API decides when one is needed (packages/rules) and the sale check refuses without it; these hold even if the
 * API skipped a check. Needs a real Postgres: DATABASE_URL (migration owner), migrations applied.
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
apiUrl.username = 'hola_api_rangeauthtest'
apiUrl.password = 'hola_api_rangeauthtest_pw'
let api: postgres.Sql
const ids: Record<string, string> = {}
let today = ''

async function credential(org: string, userId: string, premisesId: string, over: { status?: string; expiryDays?: number; verifiedBy: string }) {
  const doc = randomUUID()
  await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${doc}, ${org}, 'Credential evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${org + '/' + doc}, ${userId})`
  const [c] = await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
    values (${org}, ${userId}, ${premisesId}, 'Pharmacist', ${'DEMO-' + randomUUID().slice(0, 8)}, 'Fictional council (demo)', ${over.status ?? 'Verified'},
      app_business_day() + ${over.expiryDays ?? 365}::int, ${doc}, ${over.verifiedBy})
    returning id`
  return c!.id as string
}

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = postgres(apiUrl.toString(), { max: 1, onnotice: () => {} })
  today = ((await owner`select app_business_day()::text as d`)[0]!.d as string)
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Range auth db ' + org}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'R' + randomUUID().slice(0, 6)}, 'Branch', 'Retail Pharmacy') returning id`
    const [p2] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'S' + randomUUID().slice(0, 6)}, 'Second branch', 'Retail Pharmacy') returning id`
    Object.assign(ids, { [`org_${org}`]: o!.id, [`prem_${org}`]: p!.id, [`prem2_${org}`]: p2!.id })
    for (const [k, role] of [['verifier', 'Superintendent / PIC'], ['pic', 'Superintendent / PIC'], ['gm', 'General Manager'], ['lapsed', 'Superintendent / PIC'], ['farcred', 'Superintendent / PIC']] as const) {
      const [u] = await owner`insert into users (organization_id, full_name) values (${o!.id}, ${k}) returning id`
      await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${o!.id}, ${u!.id}, ${role}, ${p!.id})`
      ids[`${k}_${org}`] = u!.id
    }
    ids[`cred_pic_${org}`] = await credential(o!.id, ids[`pic_${org}`]!, p!.id, { verifiedBy: ids[`verifier_${org}`]! })
    // A General Manager who is also a pharmacist still lacks the Superintendent / PIC role.
    ids[`cred_gm_${org}`] = await credential(o!.id, ids[`gm_${org}`]!, p!.id, { verifiedBy: ids[`verifier_${org}`]! })
    ids[`cred_lapsed_${org}`] = await credential(o!.id, ids[`lapsed_${org}`]!, p!.id, { expiryDays: 0, verifiedBy: ids[`verifier_${org}`]! })
    // In charge here, but their only credential is recorded at the second premises (provisional: must be here).
    ids[`cred_farcred_${org}`] = await credential(o!.id, ids[`farcred_${org}`]!, p2!.id, { verifiedBy: ids[`verifier_${org}`]! })
    // In charge at the second premises and General Manager at the first: authorizes only at the second (provisional).
    const [elsewhere] = await owner`insert into users (organization_id, full_name) values (${o!.id}, 'elsewhere') returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values
      (${o!.id}, ${elsewhere!.id}, 'Superintendent / PIC', ${p2!.id}), (${o!.id}, ${elsewhere!.id}, 'General Manager', ${p!.id})`
    ids[`elsewhere_${org}`] = elsewhere!.id
    ids[`cred_elsewhere_${org}`] = await credential(o!.id, elsewhere!.id, p2!.id, { verifiedBy: ids[`verifier_${org}`]! })
  }
})

afterAll(async () => {
  await api.end()
  await owner.end()
})

const asA = <T>(work: (tx: postgres.TransactionSql) => Promise<T>) => withTenant(api, ids.org_a!, work)

async function product(org = 'a'): Promise<string> {
  const [m] = await owner`insert into master_products (organization_id, generic_name, base_unit, created_by)
    values (${ids[`org_${org}`]!}, ${'Demo amoxicillin ' + randomUUID().slice(0, 6)}, 'capsule', ${ids[`gm_${org}`]!}) returning id`
  return m!.id as string
}

/** An approved, prescription-only rule version of the product (fictional demo data), in force today. */
async function approvedVersion(productId: string, status: 'Approved' | 'Draft' = 'Approved'): Promise<string> {
  return asA(async (t) => {
    const [r] = await t`insert into regulatory_rule_versions (organization_id, product_id, permitted_categories, prescription_required,
        source_reference, source_authority, source_checked_on, effective_from, created_by)
      values (${ids.org_a!}, ${productId}, '{"Retail Pharmacy"}'::premises_category[], true,
        'Fictional demo — pharmacist to confirm', 'Fictional authority (demo)', ${today}, ${today}, ${ids.pic_a!}) returning id`
    if (status === 'Approved') {
      await t`update regulatory_rule_versions set status = 'Pending review', submitted_by = ${ids.pic_a!} where id = ${r!.id}`
      await t`update regulatory_rule_versions set status = 'Approved', approved_by = ${ids.pic_a!} where id = ${r!.id}`
    }
    return r!.id as string
  })
}

/** A product with an approved rule version, ready to authorize. */
async function medicine(): Promise<{ productId: string; versionId: string }> {
  const productId = await product()
  return { productId, versionId: await approvedVersion(productId) }
}

type Auth = { by: string; credential: string; version: string }

/** Adds the product to the range as `by`; with `authorize`, that person then authorizes it as its own step, in the same transaction. */
async function add(productId: string, by: string, authorize?: Auth, premisesId = ids.prem_a!) {
  return asA(async (t) => {
    const [r] = await t`insert into premises_assortments (organization_id, premises_id, product_id, created_by)
      values (${ids.org_a!}, ${premisesId}, ${productId}, ${by})
      returning id, authorized_by, authorized_at, authorization_credential_id, authorized_rule_version_id`
    if (!authorize) return r!
    const [a] = await t`update premises_assortments set authorized_by = ${authorize.by}, authorization_credential_id = ${authorize.credential},
        authorized_rule_version_id = ${authorize.version}, updated_by = ${authorize.by} where id = ${r!.id}
      returning id, authorized_by, authorized_at, authorization_credential_id, authorized_rule_version_id`
    return a!
  })
}

const authorize = (id: string, a: Auth, updatedBy = a.by) =>
  asA((t) => t`update premises_assortments set authorized_by = ${a.by}, authorization_credential_id = ${a.credential}, authorized_rule_version_id = ${a.version},
    updated_by = ${updatedBy} where id = ${id}`)

const withdraw = (id: string, by: string) =>
  asA((t) => t`update premises_assortments set authorized_by = null, authorization_credential_id = null, authorized_rule_version_id = null, updated_by = ${by} where id = ${id}`)

const state = async (id: string) =>
  (await owner`select active, authorized_by, authorized_at, authorization_credential_id, authorized_rule_version_id from premises_assortments where id = ${id}`)[0]!

const history = (assortmentId: string) =>
  owner`select kind, by_user_id, credential_id, rule_version_id from premises_assortment_authorizations where assortment_id = ${assortmentId} order by occurred_at, kind`

const pic = (version: string): Auth => ({ by: ids.pic_a!, credential: ids.cred_pic_a!, version })

describe('AC-31: pharmacist authorization of a range entry (migration 0022)', () => {
  it('a Superintendent / PIC here authorizes on their own credential recorded here, under an approved rule version; the time is the server\'s; the history keeps it', async () => {
    const m = await medicine()
    const r = await add(m.productId, ids.pic_a!, pic(m.versionId))
    expect(r).toMatchObject({ authorized_by: ids.pic_a, authorization_credential_id: ids.cred_pic_a, authorized_rule_version_id: m.versionId })
    expect(r.authorized_at).toBeInstanceOf(Date)
    expect(await history(r.id)).toEqual([{ kind: 'Authorized', by_user_id: ids.pic_a, credential_id: ids.cred_pic_a, rule_version_id: m.versionId }])
  })

  it('a General Manager adds it, unauthorized; only the person making the change authorizes; the same version twice is refused; a new version is authorized again', async () => {
    const m = await medicine()
    const r = await add(m.productId, ids.gm_a!)
    expect(r).toMatchObject({ authorized_by: null, authorized_at: null })
    expect(await history(r.id)).toEqual([])
    // Naming someone else as the authorizer is refused.
    await expect(authorize(r.id, pic(m.versionId), ids.gm_a!)).rejects.toThrow(/Only the person making the change/)
    await authorize(r.id, pic(m.versionId))
    expect(await state(r.id)).toMatchObject({ authorized_by: ids.pic_a, authorized_rule_version_id: m.versionId })
    // Not again under the same version, by anyone, nor by swapping only the credential.
    await expect(authorize(r.id, { by: ids.verifier_a!, credential: ids.cred_pic_a!, version: m.versionId })).rejects.toThrow(/already authorized under this rule version/)
    await expect(asA((t) => t`update premises_assortments set authorization_credential_id = ${ids.cred_gm_a!}, updated_by = ${ids.pic_a!} where id = ${r.id}`)).rejects.toThrow(
      /already authorized under this rule version/,
    )
    // A new approved version: the pharmacist authorizes again under it, and the history keeps both.
    const v2 = await approvedVersion(m.productId)
    await authorize(r.id, pic(v2))
    expect((await history(r.id)).map((h) => h.rule_version_id)).toEqual([m.versionId, v2])
  })

  it('refuses a General Manager with a Pharmacist credential, an expired credential, someone else\'s credential, a suspended pharmacist', async () => {
    const v = async () => (await medicine())
    let m = await v()
    await expect(add(m.productId, ids.gm_a!, { by: ids.gm_a!, credential: ids.cred_gm_a!, version: m.versionId })).rejects.toThrow(/Superintendent \/ PIC/)
    m = await v()
    await expect(add(m.productId, ids.lapsed_a!, { by: ids.lapsed_a!, credential: ids.cred_lapsed_a!, version: m.versionId })).rejects.toThrow(/verified, unexpired Pharmacist credential/)
    m = await v()
    await expect(add(m.productId, ids.verifier_a!, { by: ids.verifier_a!, credential: ids.cred_pic_a!, version: m.versionId })).rejects.toThrow(/own verified/)
    m = await v()
    await owner`update users set status = 'Suspended' where id = ${ids.pic_a!}`
    try {
      await expect(add(m.productId, ids.pic_a!, pic(m.versionId))).rejects.toThrow(/suspended/)
    } finally {
      await owner`update users set status = 'Active' where id = ${ids.pic_a!}`
    }
  })

  it('the credential must be recorded at this premises (provisional), as for restricted dispensing', async () => {
    const m = await medicine()
    await expect(add(m.productId, ids.farcred_a!, { by: ids.farcred_a!, credential: ids.cred_farcred_a!, version: m.versionId })).rejects.toThrow(/recorded at this premises/)
  })

  it('names an approved rule version of this product: not a draft, not another product\'s', async () => {
    const productId = await product()
    const draft = await approvedVersion(productId, 'Draft')
    await expect(add(productId, ids.pic_a!, pic(draft))).rejects.toThrow(/approved rule version of this product/)
    const other = await medicine()
    await expect(add(productId, ids.pic_a!, pic(other.versionId))).rejects.toThrow(/approved rule version of this product/)
  })

  it('refuses a credential or authorizer of another organization', async () => {
    const m = await medicine()
    await expect(add(m.productId, ids.pic_a!, { ...pic(m.versionId), credential: ids.cred_pic_b! })).rejects.toThrow(/own verified/)
    const m2 = await medicine()
    await expect(add(m2.productId, ids.pic_b!, { by: ids.pic_b!, credential: ids.cred_pic_b!, version: m2.versionId })).rejects.toThrow(/another organization|suspended or unknown/)
  })

  it('taking the product out of the range clears the authorization (the history keeps it); putting it back needs a new one; level changes keep it', async () => {
    const m = await medicine()
    const r = await add(m.productId, ids.pic_a!, pic(m.versionId))
    await asA((t) => t`update premises_assortments set active = false, updated_by = ${ids.gm_a!} where id = ${r.id}`)
    expect(await state(r.id)).toMatchObject({ active: false, authorized_by: null, authorized_at: null, authorization_credential_id: null, authorized_rule_version_id: null })
    await asA((t) => t`update premises_assortments set active = true, updated_by = ${ids.gm_a!} where id = ${r.id}`)
    expect(await state(r.id)).toMatchObject({ active: true, authorized_by: null })
    // The end of the authorization is in the history too, by whoever took the product out (security review of PR C).
    expect((await history(r.id)).map((h) => [h.kind, h.by_user_id])).toEqual([
      ['Authorized', ids.pic_a],
      ['Cleared', ids.gm_a],
    ])
    await authorize(r.id, pic(m.versionId))
    const before = await state(r.id)
    await asA((t) => t`update premises_assortments set max_qty = 500, updated_by = ${ids.gm_a!} where id = ${r.id}`)
    expect(await state(r.id)).toMatchObject({ authorized_by: ids.pic_a, authorized_at: before.authorized_at })
  })

  it('only a pharmacist who may authorize here withdraws one from a product in the range; the history records the withdrawal', async () => {
    const m = await medicine()
    const r = await add(m.productId, ids.pic_a!, pic(m.versionId))
    await expect(withdraw(r.id, ids.gm_a!)).rejects.toThrow(/withdraws an authorization/)
    await expect(withdraw(r.id, ids.elsewhere_a!)).rejects.toThrow(/withdraws an authorization/)
    // In charge here, but holding no credential: refused too.
    await expect(withdraw(r.id, ids.verifier_a!)).rejects.toThrow(/withdraws an authorization/)
    expect(await state(r.id)).toMatchObject({ active: true, authorized_by: ids.pic_a })
    await withdraw(r.id, ids.pic_a!)
    expect(await state(r.id)).toMatchObject({ active: true, authorized_by: null, authorized_rule_version_id: null })
    expect((await history(r.id)).map((h) => [h.kind, h.by_user_id])).toEqual([
      ['Authorized', ids.pic_a],
      ['Withdrawn', ids.pic_a],
    ])
  })

  it('the history can be read but never written, changed or deleted by the app; nor changed or deleted by the database owner', async () => {
    const m = await medicine()
    const r = await add(m.productId, ids.pic_a!, pic(m.versionId))
    expect(await asA((t) => t`select kind from premises_assortment_authorizations where assortment_id = ${r.id}`)).toHaveLength(1)
    await expect(asA((t) => t`insert into premises_assortment_authorizations (organization_id, assortment_id, premises_id, product_id, kind, by_user_id, occurred_at)
      values (${ids.org_a!}, ${r.id}, ${ids.prem_a!}, ${m.productId}, 'Withdrawn', ${ids.gm_a!}, now())`)).rejects.toThrow(/permission denied/)
    await expect(asA((t) => t`delete from premises_assortment_authorizations where assortment_id = ${r.id}`)).rejects.toThrow(/permission denied/)
    await expect(owner`update premises_assortment_authorizations set by_user_id = ${ids.gm_a!} where assortment_id = ${r.id}`).rejects.toThrow()
    await expect(owner`delete from premises_assortment_authorizations where assortment_id = ${r.id}`).rejects.toThrow()
    // Another organization sees none of it.
    expect(await withTenant(api, ids.org_b!, (t) => t`select id from premises_assortment_authorizations where assortment_id = ${r.id}`)).toHaveLength(0)
  })

  it('known limit, pinned: the database takes updated_by as the actor even when the statement does not set it (no session user yet; backlog)', async () => {
    const m = await medicine()
    const r = await add(m.productId, ids.gm_a!)
    // The pharmacist was the last to change the row...
    await asA((t) => t`update premises_assortments set max_qty = 400, updated_by = ${ids.pic_a!} where id = ${r.id}`)
    // ...so a later statement that names them as authorizer, without naming who makes the change, is accepted.
    await asA((t) => t`update premises_assortments set authorized_by = ${ids.pic_a!}, authorization_credential_id = ${ids.cred_pic_a!}, authorized_rule_version_id = ${m.versionId} where id = ${r.id}`)
    expect(await state(r.id)).toMatchObject({ authorized_by: ids.pic_a })
  })

  it('the time of an authorization cannot be written by the caller', async () => {
    const r = await add(await product(), ids.gm_a!)
    await expect(asA((t) => t`update premises_assortments set authorized_at = now() - interval '1 year', updated_by = ${ids.gm_a!} where id = ${r.id}`)).rejects.toThrow(/permission denied/)
  })

  it('the Superintendent / PIC role must be at that premises (provisional): a pharmacist in charge elsewhere cannot authorize here', async () => {
    let m = await medicine()
    const elsewhere = (version: string): Auth => ({ by: ids.elsewhere_a!, credential: ids.cred_elsewhere_a!, version })
    await expect(add(m.productId, ids.elsewhere_a!, elsewhere(m.versionId))).rejects.toThrow(/Superintendent \/ PIC at this premises/)
    const r = await add(m.productId, ids.elsewhere_a!, elsewhere(m.versionId), ids.prem2_a!)
    expect(r).toMatchObject({ authorized_by: ids.elsewhere_a, authorization_credential_id: ids.cred_elsewhere_a })
    // As the updater too: the General Manager here may change levels but not authorize.
    m = await medicine()
    const here = await add(m.productId, ids.gm_a!)
    await expect(authorize(here.id, elsewhere(m.versionId))).rejects.toThrow(/Superintendent \/ PIC at this premises/)
  })
})

describe('authorizing is its own step (migration 0022, security review of PR C)', () => {
  it('AC-31: a range row cannot be authorized as it is inserted: the app role has no grant, and the trigger refuses even the owner', async () => {
    const m = await medicine()
    await expect(
      asA((t) => t`insert into premises_assortments (organization_id, premises_id, product_id, created_by, authorized_by, authorization_credential_id, authorized_rule_version_id)
        values (${ids.org_a!}, ${ids.prem_a!}, ${m.productId}, ${ids.pic_a!}, ${ids.pic_a!}, ${ids.cred_pic_a!}, ${m.versionId})`),
    ).rejects.toThrow(/permission denied/)
    await expect(
      owner`insert into premises_assortments (organization_id, premises_id, product_id, created_by, authorized_by, authorization_credential_id, authorized_rule_version_id)
        values (${ids.org_a!}, ${ids.prem_a!}, ${m.productId}, ${ids.pic_a!}, ${ids.pic_a!}, ${ids.cred_pic_a!}, ${m.versionId})`,
    ).rejects.toThrow(/authorized as its own step/)
  })
})

describe('trigger order on premises_assortments (migration 0022)', () => {
  it('the row checks run before the authorization, by explicit name prefixes; this fails if the order changes', async () => {
    // Postgres fires triggers of the same kind in name order (byte order). Every BEFORE ROW INSERT/UPDATE trigger, in that order:
    const rows = await owner`select tgname from pg_trigger
      where tgrelid = 'public.premises_assortments'::regclass and not tgisinternal
        and (tgtype & 1) = 1 and (tgtype & 2) = 2 and (tgtype & (4 | 16)) <> 0
      order by tgname collate "C"`
    expect(rows.map((r) => r.tgname)).toEqual(['premises_assortments_10_checks', 'premises_assortments_20_pharmacist'])
  })

  it('a row the checks refuse is refused by them, before the authorization is considered', async () => {
    // A's General Manager authorizing, with the change named as made by B's General Manager: the checks refuse the
    // person (another organization); were the authorization first, it would refuse the General Manager instead.
    const m = await medicine()
    const r = await add(m.productId, ids.gm_a!)
    await expect(authorize(r.id, { by: ids.gm_a!, credential: ids.cred_gm_a!, version: m.versionId }, ids.gm_b!)).rejects.toThrow(/User belongs to another organization/)
  })
})
