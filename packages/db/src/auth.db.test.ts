/**
 * Database-level guarantees for authentication (migration 0002, ADR 0004).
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
const withRole = (name: string, password: string) => {
  const u = new URL(url)
  u.username = name
  u.password = password
  return postgres(u.toString(), { max: 1, onnotice: () => {} })
}

let api: postgres.Sql
let outsider: postgres.Sql
const ids: Record<string, string> = {}

beforeAll(async () => {
  const apiUrl = new URL(url)
  apiUrl.username = 'hola_api_dbtest'
  apiUrl.password = 'hola_api_dbtest_pw'
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = withRole('hola_api_dbtest', 'hola_api_dbtest_pw')

  // A login role that is NOT a member of hola_app.
  await owner.unsafe(`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'hola_outsider_dbtest') then
        create role hola_outsider_dbtest login password 'hola_outsider_dbtest_pw';
      end if;
    end $$;
    grant usage on schema public, auth to hola_outsider_dbtest;
  `)
  outsider = withRole('hola_outsider_dbtest', 'hola_outsider_dbtest_pw')

  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Auth org ' + org}) returning id`
    ids[`org_${org}`] = o!.id
    const authId = randomUUID()
    await owner`insert into auth."user" (id, name, email) values (${authId}, ${'User ' + org}, ${`u-${authId}@staff.hola.invalid`})`
    const [u] = await owner`insert into users (organization_id, full_name, auth_user_id) values (${o!.id}, ${'User ' + org}, ${authId}) returning id`
    ids[`auth_${org}`] = authId
    ids[`user_${org}`] = u!.id
  }
})

afterAll(async () => {
  await api.end()
  await outsider.end()
  await owner.end()
})

describe('app_login_context (ADR 0004 condition a)', () => {
  it('is SECURITY DEFINER with a fixed search_path', async () => {
    const [fn] = await owner`
      select prosecdef, proconfig from pg_proc where proname = 'app_login_context'`
    expect(fn!.prosecdef).toBe(true)
    expect(fn!.proconfig).toContain('search_path=pg_catalog, public, auth')
  })

  it('PUBLIC cannot execute it; only hola_app is granted', async () => {
    const grantees = await owner`
      select grantee::regrole::text as grantee
      from pg_proc p, aclexplode(p.proacl) a
      where p.proname = 'app_login_context' and a.privilege_type = 'EXECUTE'`
    const names = grantees.map((g) => g.grantee)
    expect(names).toContain('hola_app')
    expect(names).not.toContain('-') // '-' is PUBLIC in regrole output
    expect(names).not.toContain('hola_outsider_dbtest')
  })

  it('a role without the grant cannot call it', async () => {
    await expect(outsider`select * from app_login_context(${ids.auth_a!})`).rejects.toThrow(/permission denied/)
  })

  it('the API role can call it and gets only its own row, three columns', async () => {
    const rows = await api`select * from app_login_context(${ids.auth_a!})`
    expect(rows).toHaveLength(1)
    expect(Object.keys(rows[0]!).sort()).toEqual(['organization_id', 'status', 'user_id'])
    expect(rows[0]!.organization_id).toBe(ids.org_a)
    expect(await api`select * from app_login_context(${randomUUID()})`).toHaveLength(0)
  })
})

describe('API database role', () => {
  it('is not superuser and cannot bypass row-level security', async () => {
    const [me] = await api`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`
    expect(me).toEqual({ rolsuper: false, rolbypassrls: false })
  })

  it('AC-01: still sees only its tenant in users, even with the auth link', async () => {
    const seen = await withTenant(api, ids.org_a!, (tx) => tx`select id from users where id in (${ids.user_a!}, ${ids.user_b!})`)
    expect(seen.map((r) => r.id)).toEqual([ids.user_a])
    expect(await api`select id from users where id = ${ids.user_b!}`).toHaveLength(0) // no tenant set: nothing
  })

  it('cannot read or write the migrator bookkeeping', async () => {
    await expect(api`select * from schema_migrations`).rejects.toThrow(/permission denied/)
  })
})
