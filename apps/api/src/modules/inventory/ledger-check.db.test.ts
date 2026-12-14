/**
 * The nightly ledger check (Phase 2 Step 2.4 PR B, decided 14 Dec 2026; spec §7.4, AC-14) against a real
 * Postgres, as the jobs' own login role (a member of hola_app and hola_jobs, no BYPASSRLS): each organization is
 * checked through withTenant() for drift and negative balances, and each run is recorded.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, ensureApiLoginRole, ensureJobsLoginRole, withTenant } from '@hola/db'
import { runLedgerCheck, type LedgerCheckLog } from './ledger-check.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const owner = createDb(url, { max: 1 }).client
const roleUrl = (name: string) => {
  const u = new URL(url)
  u.username = name
  u.password = `${name}_pw_long`
  return u.toString()
}
let jobs: ReturnType<typeof createDb>['client']
const ids: Record<string, string> = {}

/** An organization with one location, user, product and batch, and stock of 10 posted through post_stock. */
async function organization(name: string) {
  const [o] = await owner`insert into organizations (name) values (${name}) returning id`
  const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
  const [p] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
    values (${o!.id}, ${le!.id}, ${'L' + randomUUID().slice(0, 6)}, 'Branch', 'Retail Pharmacy') returning id`
  const [loc] = await owner`insert into stock_locations (organization_id, premises_id, name, kind) values (${o!.id}, ${p!.id}, 'Store', 'Store') returning id`
  const [u] = await owner`insert into users (organization_id, full_name) values (${o!.id}, 'Storekeeper') returning id`
  const [prod] = await owner`insert into master_products (organization_id, generic_name, base_unit, demo) values (${o!.id}, 'Demo cetirizine 10 mg', 'tablet', true) returning id`
  const [b] = await owner`insert into stock_batches (organization_id, product_id, batch_number, expiry) values (${o!.id}, ${prod!.id}, ${'C-' + randomUUID().slice(0, 6)}, '2028-06-30') returning id`
  const lines = JSON.stringify([{ movement_type: 'purchase_receipt', location_id: loc!.id, batch_id: b!.id, quantity: 10 }])
  await withTenant(owner, o!.id, (t) => t`select * from post_stock(${randomUUID()}, 'purchase_receipt', 'GRN-1', ${u!.id}, null, null, false, ${lines}::jsonb)`)
  return { id: o!.id as string, location: loc!.id as string, batch: b!.id as string }
}

beforeAll(async () => {
  await ensureApiLoginRole(owner, roleUrl('hola_api_ledgercheck'))
  await ensureJobsLoginRole(owner, roleUrl('hola_jobs_ledgercheck'), roleUrl('hola_api_ledgercheck'))
  jobs = createDb(roleUrl('hola_jobs_ledgercheck'), { max: 2 }).client
  const clean = await organization('Ledger check clean')
  const negative = await organization('Ledger check negative')
  const drift = await organization('Ledger check drift')
  // A balance below zero with its movements (as a replayed offline sale leaves it): problems, no drift.
  // Made by the owner directly; the app role cannot (only post_stock writes the ledger, migration 0023).
  await owner`update stock_balances set on_hand = -3 where batch_id = ${negative.batch}`
  // Drift: a balance that differs from its movements. Only the database owner can cause this.
  await owner`update stock_balances set on_hand = on_hand + 1 where batch_id = ${drift.batch}`
  Object.assign(ids, { clean: clean.id, negative: negative.id, drift: drift.id })
})

afterAll(async () => {
  await jobs?.end()
  await owner.end()
})

const runsOf = (org: string) => owner`select status, drift_count, negative_count from ledger_check_runs where organization_id = ${org} order by finished_at`

describe('AC-14: the nightly ledger check', () => {
  it('a clean organization records ok; one with drift or a negative balance records problems; the exit code says so', async () => {
    const log: LedgerCheckLog[] = []
    const summary = await runLedgerCheck(jobs, { organizations: [ids.clean!, ids.negative!, ids.drift!], log: (e) => log.push(e) })
    expect(summary.results.map((r) => [r.organizationId, r.status, r.driftCount, r.negativeCount])).toEqual([
      [ids.clean, 'ok', 0, 0],
      // -3 on hand against movements of +10 is both drift and a negative balance.
      [ids.negative, 'problems', 1, 1],
      [ids.drift, 'problems', 1, 0],
    ])
    expect(summary.exitCode).toBe(1)
    expect((await runsOf(ids.clean!)).at(-1)).toMatchObject({ status: 'ok', drift_count: 0, negative_count: 0 })
    expect((await runsOf(ids.drift!)).at(-1)).toMatchObject({ status: 'problems', drift_count: 1, negative_count: 0 })
    // The alert: one error entry per organization with problems, with counts only, never stock details.
    const errors = log.filter((e) => e.event === 'ledger_check_problems')
    expect(errors.map((e) => e.organizationId).sort()).toEqual([ids.drift, ids.negative].sort())
    expect(Object.keys(errors[0]!).sort()).toEqual(['driftCount', 'event', 'level', 'negativeCount', 'organizationId', 'status'].sort())
  })

  it('each organization is checked under its own row-level security: one organization\'s problems never appear in another\'s run', async () => {
    const summary = await runLedgerCheck(jobs, { organizations: [ids.clean!] })
    expect(summary.results).toEqual([{ organizationId: ids.clean, status: 'ok', driftCount: 0, negativeCount: 0 }])
    expect(summary.exitCode).toBe(0)
  })

  it('without a list it checks every organization the jobs role may list', async () => {
    const summary = await runLedgerCheck(jobs, {})
    expect(summary.results.map((r) => r.organizationId)).toEqual(expect.arrayContaining([ids.clean, ids.negative, ids.drift]))
  })

  it('a check that cannot complete is reported as failed with exit code 2; the others still run', async () => {
    const log: LedgerCheckLog[] = []
    const missing = randomUUID()
    const summary = await runLedgerCheck(jobs, { organizations: [missing, ids.clean!], log: (e) => log.push(e) })
    expect(summary.results.map((r) => [r.organizationId, r.status])).toEqual([
      [missing, 'failed'],
      [ids.clean, 'ok'],
    ])
    expect(summary.exitCode).toBe(2)
    expect(await runsOf(missing)).toEqual([]) // no such organization: the failure is in the log and the exit code only
    expect(log.some((e) => e.level === 'error' && e.event === 'ledger_check_failed' && e.organizationId === missing)).toBe(true)
    expect(log.at(-1)).toMatchObject({ level: 'error', event: 'ledger_check_done', checked: 2, problems: 0, failed: 1 })
  })

  it('refuses to run as the database owner, which bypasses row-level security: nothing is checked, exit code 2', async () => {
    const log: LedgerCheckLog[] = []
    const summary = await runLedgerCheck(owner, { organizations: [ids.clean!], log: (e) => log.push(e) })
    expect(summary).toEqual({ results: [], exitCode: 2 })
    expect(log).toEqual([expect.objectContaining({ level: 'error', event: 'ledger_check_misconfigured' })])
  })

  it('refuses to run as the API role (not a member of hola_jobs)', async () => {
    const api = createDb(roleUrl('hola_api_ledgercheck'), { max: 1 }).client
    try {
      expect(await runLedgerCheck(api, { organizations: [ids.clean!] })).toEqual({ results: [], exitCode: 2 })
    } finally {
      await api.end()
    }
  })

  it('a failed run\'s start, bounded by the database clock as recordFailure does, is accepted even when the job host runs ahead', async () => {
    const before = (await runsOf(ids.clean!)).length
    const ahead = new Date(Date.now() + 3_600_000)
    await withTenant(jobs, ids.clean!, (t) => t`insert into ledger_check_runs (organization_id, started_at, status)
      values (${ids.clean!}, least(${ahead.toISOString()}::timestamptz, clock_timestamp()), 'failed')`)
    expect((await runsOf(ids.clean!)).length).toBe(before + 1)
  })

  it('no organizations named explicitly is a clean run', async () => {
    const summary = await runLedgerCheck(jobs, { organizations: [] })
    expect(summary).toMatchObject({ results: [], exitCode: 0 })
  })
})
