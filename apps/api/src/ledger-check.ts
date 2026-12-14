/**
 * The nightly ledger check (Phase 2 Step 2.4 PR B; docs/operations/ledger-check.md):
 *
 *   pnpm --filter @hola/api ledger:check [--org <id>]...
 *
 * Connects with JOBS_DATABASE_URL: the jobs' own login role (`pnpm db:roles` creates it), a member of hola_app
 * and hola_jobs, never the migration owner or the API's role. Checks every organization (or those named with
 * --org) for ledger drift and negative balances, records each run, and prints one JSON line per event: errors on
 * stderr, the rest on stdout. Exit code: 0 all ok, 1 problems found, 2 a check failed or the job is misconfigured.
 */
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createDb } from '@hola/db'
import { runLedgerCheck, type LedgerCheckLog } from './modules/inventory/ledger-check.ts'

try {
  process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url))) // local development
} catch {
  // no .env file: use the environment as given
}

const { values } = parseArgs({ options: { org: { type: 'string', multiple: true } } })
const url = process.env.JOBS_DATABASE_URL
if (!url) {
  console.error(JSON.stringify({ level: 'error', event: 'ledger_check_misconfigured', error: 'JOBS_DATABASE_URL is not set (run pnpm db:roles with it set)' }))
  process.exit(2)
}

const sql = createDb(url, { max: 1 }).client
const print = (entry: LedgerCheckLog) => {
  const line = JSON.stringify({ time: new Date().toISOString(), job: 'ledger-check', ...entry })
  if (entry.level === 'error') console.error(line)
  else console.log(line)
}
try {
  const { exitCode } = await runLedgerCheck(sql, { ...(values.org ? { organizations: values.org } : {}), log: print })
  process.exitCode = exitCode
} catch (e) {
  // Listing the organizations failed (wrong role, database down): nothing was checked.
  const err = e as { name?: string; code?: string }
  print({ level: 'error', event: 'ledger_check_failed', error: [err.name ?? 'Error', err.code].filter(Boolean).join(' ') })
  process.exitCode = 2
} finally {
  await sql.end()
}
