/**
 * Database-level guarantees for users and role assignments (migration 0010, Step 1.5).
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
apiUrl.username = 'hola_api_peopledb'
apiUrl.password = 'hola_api_peopledb_pw'
let api: postgres.Sql
const ids: Record<string, string> = {}
let today = ''

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = postgres(apiUrl.toString(), { max: 1, onnotice: () => {} })
  today = (await owner`select app_business_day()::text as d`)[0]!.d as string
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'People db ' + org}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
      values (${o!.id}, ${le!.id}, ${'Q' + randomUUID().slice(0, 6)}, 'P', 'Retail Pharmacy') returning id`
    const [u] = await owner`insert into users (organization_id, full_name) values (${o!.id}, 'Staff') returning id`
    Object.assign(ids, { [`org_${org}`]: o!.id, [`prem_${org}`]: p!.id, [`user_${org}`]: u!.id })
  }
})

afterAll(async () => {
  await api.end()
  await owner.end()
})

const asA = <T>(work: (tx: postgres.TransactionSql) => Promise<T>) => withTenant(api, ids.org_a!, work)
const assign = (from: string | null, to: string | null = null) =>
  asA((tx) => tx`insert into role_assignments (organization_id, user_id, role, premises_id, effective_from, effective_to)
    values (${ids.org_a!}, ${ids.user_a!}, 'Cashier', ${ids.prem_a!}, coalesce(${from}::date, app_business_day()), ${to}::date) returning id`)

describe('the API never deletes people or rewrites their history', () => {
  it('users and role assignments cannot be deleted; created_at, organization and role details are fixed', async () => {
    const [ra] = await assign(today)
    await expect(asA((tx) => tx`delete from role_assignments where id = ${ra!.id}`)).rejects.toThrow(/permission denied/)
    await expect(asA((tx) => tx`delete from users where id = ${ids.user_a!}`)).rejects.toThrow(/permission denied/)
    await expect(asA((tx) => tx`insert into users (organization_id, full_name, created_at) values (${ids.org_a!}, 'Old', now() - interval '1 year')`)).rejects.toThrow(/permission denied/)
    await expect(asA((tx) => tx`insert into users (organization_id, full_name, status) values (${ids.org_a!}, 'S', 'Suspended')`)).rejects.toThrow(/permission denied/)
    for (const set of ['role = \'Owner\'', 'premises_id = null', 'effective_from = effective_from - 30', 'user_id = user_id'])
      await expect(asA((tx) => tx.unsafe(`update role_assignments set ${set} where id = $1`, [ra!.id]))).rejects.toThrow(/permission denied/)
  })

  it('a role cannot start before today or end before today through the API; the owner (data migration) can', async () => {
    await expect(assign('2026-01-01')).rejects.toThrow(/cannot start before today/)
    const [ra] = await assign(null)
    // Ending "as of yesterday" would send today's earlier offline sales to review (review of PR A).
    await expect(asA((tx) => tx`update role_assignments set effective_to = app_business_day() - 1 where id = ${ra!.id}`)).rejects.toThrow(/cannot end before today/)
    await asA((tx) => tx`update role_assignments set effective_to = app_business_day() where id = ${ra!.id}`)
    // Once a role's last day has passed it is history: the owner ends one yesterday, the API cannot reopen it.
    const [old] = await owner`insert into role_assignments (organization_id, user_id, role, premises_id, effective_from, effective_to)
      values (${ids.org_a!}, ${ids.user_a!}, 'Cashier', ${ids.prem_a!}, '2026-01-01', app_business_day() - 1) returning id`
    await expect(asA((tx) => tx`update role_assignments set effective_to = null where id = ${old!.id}`)).rejects.toThrow(/ended role cannot be changed/)
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id, effective_from)
      values (${ids.org_a!}, ${ids.user_a!}, 'PharmTech', ${ids.prem_a!}, '2026-01-01')`
  })

  it('a new assignment starts on today\'s business day (Africa/Dar_es_Salaam) by default', async () => {
    const [r] = await owner`insert into role_assignments (organization_id, user_id, role, premises_id)
      values (${ids.org_a!}, ${ids.user_a!}, 'Inventory Officer', ${ids.prem_a!}) returning effective_from::text as d`
    expect(r!.d).toBe(today)
  })
})

describe('roles and premises', () => {
  it('premises-locked roles need a premises; Owner and System Administrator are organization-wide', async () => {
    await expect(owner`insert into role_assignments (organization_id, user_id, role) values (${ids.org_a!}, ${ids.user_a!}, 'Cashier')`).rejects.toThrow(/role_assignments_premises_by_role/)
    await expect(owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${ids.org_a!}, ${ids.user_a!}, 'Owner', ${ids.prem_a!})`).rejects.toThrow(
      /role_assignments_premises_by_role/,
    )
  })

  it('AC-01: an assignment cannot name another organization\'s user or premises, whoever writes it', async () => {
    await expect(owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${ids.org_a!}, ${ids.user_b!}, 'Cashier', ${ids.prem_a!})`).rejects.toThrow(
      /another organization/,
    )
    await expect(owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${ids.org_a!}, ${ids.user_a!}, 'Cashier', ${ids.prem_b!})`).rejects.toThrow(
      /another organization/,
    )
  })
})

describe('login links', () => {
  it('a user is linked only to a login of their organization, and the API cannot move or clear the link', async () => {
    const code = 'pl' + randomUUID().slice(0, 6)
    await owner`update organizations set login_code = ${code} where id = ${ids.org_a!}`
    const login = (name: string) => owner`insert into auth."user" (id, name, email, email_verified, username, created_at, updated_at)
      values (${randomUUID()}, ${name}, ${name + '-' + randomUUID() + '@staff.hola.invalid'}, true, ${name}, now(), now()) returning id`
    const [au] = await login(`${code}.linked-1`)
    const [other] = await login(`${code}.linked-2`)
    const [foreign] = await login(`zz${code}.linked-3`)
    const [u] = await owner`insert into users (organization_id, full_name) values (${ids.org_a!}, 'Linked') returning id`
    await expect(asA((tx) => tx`update users set auth_user_id = ${foreign!.id} where id = ${u!.id}`)).rejects.toThrow(/Login belongs to another organization/)
    await asA((tx) => tx`update users set auth_user_id = ${au!.id} where id = ${u!.id}`)
    await expect(asA((tx) => tx`update users set auth_user_id = ${other!.id} where id = ${u!.id}`)).rejects.toThrow(/login link cannot be changed/)
    await expect(asA((tx) => tx`update users set auth_user_id = null where id = ${u!.id}`)).rejects.toThrow(/login link cannot be changed/)
  })
})
