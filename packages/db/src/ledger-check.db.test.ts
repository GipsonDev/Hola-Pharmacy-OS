/**
 * The nightly ledger check's database side (migration 0024, Phase 2 Step 2.4 PR B, decided 14 Dec 2026; AC-14):
 * the jobs' login role lists organization ids and nothing else, runs every check under row-level security as a
 * member of hola_app, and records each run in an append-only table. The API's role cannot list organizations.
 * Needs a real Postgres: DATABASE_URL (migration owner), migrations applied.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { ensureApiLoginRole, ensureJobsLoginRole } from './roles.ts'
import { withTenant } from './index.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const owner = postgres(url, { max: 1, onnotice: () => {} })
const roleUrl = (name: string) => {
  const u = new URL(url)
  u.username = name
  u.password = `${name}_pw_long`
  return u.toString()
}
const apiUrl = roleUrl('hola_api_checktest')
const jobsUrl = roleUrl('hola_jobs_checktest')
let api: postgres.Sql
let jobs: postgres.Sql
const ids: Record<string, string> = {}

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl)
  await ensureJobsLoginRole(owner, jobsUrl, apiUrl)
  api = postgres(apiUrl, { max: 1, onnotice: () => {} })
  jobs = postgres(jobsUrl, { max: 1, onnotice: () => {} })
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Ledger check db ' + org}) returning id`
    ids[`org_${org}`] = o!.id
  }
})

afterAll(async () => {
  await api?.end()
  await jobs?.end()
  await owner.end()
})

const run = (org: string, status: string, drift: number | null, negative: number | null, sql = jobs) =>
  withTenant(sql, ids[`org_${org}`]!, (t) => t`insert into ledger_check_runs (organization_id, started_at, status, drift_count, negative_count)
    values (${ids[`org_${org}`]!}, now(), ${status}, ${drift}, ${negative}) returning id`)

describe('listing the organizations to check (hola_jobs)', () => {
  it('the jobs role lists organization ids; the API role cannot', async () => {
    const listed = (await jobs`select * from ledger_check_organizations() as id`).map((r) => r.id)
    expect(listed).toEqual(expect.arrayContaining([ids.org_a, ids.org_b]))
    await expect(api`select * from ledger_check_organizations()`).rejects.toThrow(/permission denied/)
  })

  it('the jobs role bypasses nothing: with no organization in the session it reads no organization\'s rows', async () => {
    const [r] = await owner`select rolsuper, rolbypassrls from pg_roles where rolname = 'hola_jobs_checktest'`
    expect(r).toMatchObject({ rolsuper: false, rolbypassrls: false })
    expect(await jobs`select id from organizations`).toEqual([])
    expect(await jobs`select * from ledger_check_runs`).toEqual([])
  })

  it('the function runs as its owner with a fixed search_path and is not executable by PUBLIC', async () => {
    const [f] = await owner`select p.prosecdef, p.proconfig,
        exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as public
      from pg_proc p where p.proname = 'ledger_check_organizations'`
    expect(f!.prosecdef).toBe(true)
    expect((f!.proconfig as string[]).some((c) => c.startsWith('search_path='))).toBe(true)
    expect(f!.public).toBe(false)
  })

  it('the jobs role is never the API role, and the API role is never a member of hola_jobs', async () => {
    await expect(ensureJobsLoginRole(owner, roleUrl('hola_api_checktest'), apiUrl)).rejects.toThrow(/names the API role/)
    await expect(ensureApiLoginRole(owner, jobsUrl)).rejects.toThrow(/member of roles other than hola_app/)
    await expect(ensureJobsLoginRole(owner, roleUrl('hola_jobs'), apiUrl)).rejects.toThrow(/group role/)
    // An existing role that is not already the jobs' role is never promoted into hola_jobs.
    await owner.unsafe(`do $$ begin if not exists (select from pg_roles where rolname = 'hola_other_checktest') then create role hola_other_checktest login; end if; end $$`)
    await expect(ensureJobsLoginRole(owner, roleUrl('hola_other_checktest'), apiUrl)).rejects.toThrow(/not the jobs' role/)
    // Re-running for the jobs' own role is fine.
    await ensureJobsLoginRole(owner, jobsUrl, apiUrl)
  })
})

describe('ledger_check_runs (AC-14)', () => {
  it('records a run per organization; each organization sees only its own', async () => {
    await run('a', 'ok', 0, 0)
    await run('b', 'problems', 0, 2)
    const seenByA = await withTenant(api, ids.org_a!, (t) => t`select organization_id, status from ledger_check_runs`)
    expect(seenByA.map((r) => [r.organization_id, r.status])).toEqual([[ids.org_a, 'ok']])
  })

  it('only the jobs role records a run; the API role may only read them (security review M1)', async () => {
    await expect(run('a', 'ok', 0, 0, api)).rejects.toThrow(/permission denied/)
  })

  it('a run ends when the server records it: a future finished_at is replaced by the server\'s time', async () => {
    const [r] = await withTenant(jobs, ids.org_a!, (t) => t`insert into ledger_check_runs (organization_id, started_at, finished_at, status, drift_count, negative_count)
      values (${ids.org_a!}, now(), '2099-01-01', 'ok', 0, 0) returning extract(epoch from finished_at - clock_timestamp()) as ahead`)
    expect(Math.abs(Number(r!.ahead))).toBeLessThan(60)
    await expect(
      withTenant(jobs, ids.org_a!, (t) => t`insert into ledger_check_runs (organization_id, started_at, status, drift_count, negative_count)
        values (${ids.org_a!}, now() + interval '1 day', 'ok', 0, 0)`),
    ).rejects.toThrow(/cannot start after it finishes/)
  })

  it('the status matches the counts', async () => {
    await expect(run('a', 'ok', 1, 0)).rejects.toThrow(/check/)
    await expect(run('a', 'problems', 0, 0)).rejects.toThrow(/check/)
    await expect(run('a', 'failed', 0, 0)).rejects.toThrow(/check/)
    await run('a', 'failed', null, null)
  })

  it('a run is never changed or deleted, not even by the owner; another organization cannot write one', async () => {
    const [r] = await run('a', 'ok', 0, 0)
    await expect(withTenant(jobs, ids.org_a!, (t) => t`update ledger_check_runs set status = 'ok' where id = ${r!.id}`)).rejects.toThrow(/permission denied/)
    await expect(owner`update ledger_check_runs set status = 'failed', drift_count = null, negative_count = null where id = ${r!.id}`).rejects.toThrow(/append-only/)
    await expect(owner`delete from ledger_check_runs where id = ${r!.id}`).rejects.toThrow(/append-only/)
    await expect(
      withTenant(jobs, ids.org_b!, (t) => t`insert into ledger_check_runs (organization_id, started_at, status, drift_count, negative_count)
        values (${ids.org_a!}, now(), 'ok', 0, 0)`),
    ).rejects.toThrow(/row-level security/)
  })
})
