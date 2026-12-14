import { withTenant, type Sql } from '@hola/db'

/**
 * The nightly ledger check (Phase 2 Step 2.4 PR B, decided 14 Dec 2026; spec §7.4, AC-14). Run from cron or a
 * systemd timer (`pnpm --filter @hola/api ledger:check`, docs/operations/ledger-check.md); there is no job queue
 * yet (ADR 0001).
 *
 * It must run as the jobs' own login role (JOBS_DATABASE_URL: a member of hola_app and hola_jobs, never
 * BYPASSRLS). Each organization is checked through withTenant(), so each check sees that organization's rows only:
 * balances that differ from the sum of their movements (stock_balance_drift) and balances below zero
 * (negative_stock_exceptions). Each run is recorded in ledger_check_runs. Problems are logged as errors with
 * counts only, never stock details, and the exit code tells the timer: 0 all ok, 1 problems, 2 a check failed.
 */

export type OrganizationCheck = {
  organizationId: string
  status: 'ok' | 'problems' | 'failed'
  driftCount: number | null
  negativeCount: number | null
}

/** One structured log entry: counts and ids only. */
export type LedgerCheckLog = {
  level: 'info' | 'error'
  event: 'ledger_check_ok' | 'ledger_check_problems' | 'ledger_check_failed' | 'ledger_check_done' | 'ledger_check_misconfigured'
  organizationId?: string
  status?: OrganizationCheck['status']
  driftCount?: number | null
  negativeCount?: number | null
  /** ledger_check_failed: the error's class and code, not its message (it may quote data). */
  error?: string
  checked?: number
  problems?: number
  failed?: number
}

export type LedgerCheckSummary = { results: OrganizationCheck[]; exitCode: 0 | 1 | 2 }

/** The job was started in a way that would make its results meaningless; nothing was checked. */
export class LedgerCheckMisconfigured extends Error {}

/**
 * Refuses to run unless connected as the jobs' role: not superuser, not BYPASSRLS, a member of hola_jobs. As the
 * owner, row-level security would not apply and every organization's check would count every tenant's rows
 * (security review M2).
 */
export async function assertJobsRole(sql: Sql): Promise<void> {
  const [r] = await sql`select r.rolsuper, r.rolbypassrls, pg_has_role(current_user, 'hola_jobs', 'member') as jobs
    from pg_roles r where r.rolname = current_user`
  if (!r || r.rolsuper || r.rolbypassrls || !r.jobs) {
    throw new LedgerCheckMisconfigured('The ledger check must connect as the jobs role (JOBS_DATABASE_URL): not superuser, not BYPASSRLS, a member of hola_jobs')
  }
}

/** The organizations the jobs role may check (ledger_check_organizations, migration 0024): ids only. */
export async function organizationsToCheck(sql: Sql): Promise<string[]> {
  return (await sql`select id from ledger_check_organizations() as id`).map((r) => r.id as string)
}

async function checkOrganization(sql: Sql, organizationId: string): Promise<OrganizationCheck> {
  return withTenant(sql, organizationId, async (t) => {
    // Both counts in one statement, so they come from the same snapshot (security review L3).
    const [{ started, drift, negative }] = (await t`select clock_timestamp() as started,
        (select count(*)::int from stock_balance_drift) as drift,
        (select count(*)::int from negative_stock_exceptions) as negative`) as unknown as [{ started: Date; drift: number; negative: number }]
    const status = drift === 0 && negative === 0 ? 'ok' : 'problems'
    await t`insert into ledger_check_runs (organization_id, started_at, status, drift_count, negative_count)
      values (${organizationId}, ${started}, ${status}, ${drift}, ${negative})`
    return { organizationId, status, driftCount: drift, negativeCount: negative }
  })
}

/** Records that a check could not complete; if even that fails, the log entry is the record. */
async function recordFailure(sql: Sql, organizationId: string, started: Date): Promise<void> {
  try {
    // Never later than the database's clock, which sets finished_at: a job host running ahead must not lose the record.
    await withTenant(sql, organizationId, (t) => t`insert into ledger_check_runs (organization_id, started_at, status)
      values (${organizationId}, least(${started.toISOString()}::timestamptz, clock_timestamp()), 'failed')`)
  } catch {
    // Nothing more to do: the error is logged and the exit code is 2.
  }
}

/** Checks each organization (or every one the jobs role may list), in order, and reports every result. */
export async function runLedgerCheck(sql: Sql, o: { organizations?: ReadonlyArray<string>; log?: (entry: LedgerCheckLog) => void }): Promise<LedgerCheckSummary> {
  const log = o.log ?? (() => {})
  try {
    await assertJobsRole(sql)
    // Listed by the database, no organization at all means the wrong database or role, not a clean night (L2).
    if (!o.organizations && (await organizationsToCheck(sql)).length === 0) throw new LedgerCheckMisconfigured('No organization to check: wrong database or role?')
  } catch (e) {
    if (!(e instanceof LedgerCheckMisconfigured)) throw e
    log({ level: 'error', event: 'ledger_check_misconfigured', error: e.message })
    return { results: [], exitCode: 2 }
  }
  const organizations = o.organizations ?? (await organizationsToCheck(sql))
  const results: OrganizationCheck[] = []
  for (const organizationId of organizations) {
    const started = new Date()
    try {
      const r = await checkOrganization(sql, organizationId)
      results.push(r)
      log({
        level: r.status === 'ok' ? 'info' : 'error',
        event: r.status === 'ok' ? 'ledger_check_ok' : 'ledger_check_problems',
        organizationId,
        status: r.status,
        driftCount: r.driftCount,
        negativeCount: r.negativeCount,
      })
    } catch (e) {
      results.push({ organizationId, status: 'failed', driftCount: null, negativeCount: null })
      await recordFailure(sql, organizationId, started)
      const err = e as { name?: string; code?: string }
      log({ level: 'error', event: 'ledger_check_failed', organizationId, status: 'failed', error: [err.name ?? 'Error', err.code].filter(Boolean).join(' ') })
    }
  }
  const failed = results.filter((r) => r.status === 'failed').length
  const problems = results.filter((r) => r.status === 'problems').length
  log({ level: failed || problems ? 'error' : 'info', event: 'ledger_check_done', checked: results.length, problems, failed })
  return { results, exitCode: failed ? 2 : problems ? 1 : 0 }
}
