/**
 * Database-level guarantees for the audit log (migration 0017, Step 1.7, spec §14.3): records are keyed,
 * the log and its checkpoints are append-only for everyone, checkpoints name real records and stay in
 * their organization. Every write here is rolled back: the audit verify command walks every chain.
 * Needs a real Postgres: DATABASE_URL (migration owner), migrations applied.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { ensureApiLoginRole } from './roles.ts'
import { withTenant } from './index.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const owner = postgres(url, { max: 1, onnotice: () => {} })
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_auditdbtest'
apiUrl.password = 'hola_api_auditdbtest_pw'
let api: postgres.Sql
const ids: Record<string, string> = {}

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = postgres(apiUrl.toString(), { max: 1, onnotice: () => {} })
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name) values (${'Audit db ' + org}) returning id`
    ids[`org_${org}`] = o!.id
  }
})

afterAll(async () => {
  await api.end()
  await owner.end()
})

/** Runs `work` as the API inside organization a, then rolls back; returns what it returned or threw. */
async function asApiRolledBack(work: (t: postgres.TransactionSql) => Promise<unknown>): Promise<unknown> {
  let out: unknown
  await withTenant(api, ids.org_a!, async (t) => {
    out = await t.savepoint((s) => work(s)).catch((e: Error) => e)
    throw new Error('rollback')
  }).catch((e: Error) => {
    if (e.message !== 'rollback') throw e
  })
  return out
}
const record = (t: postgres.TransactionSql, keyId = 'hmac-test-key-id') =>
  t`insert into audit_events (organization_id, chain_position, action, entity_type, entity_id, record_hash, hash_key_id)
    values (${ids.org_a!}, 1, 'test', 'test', 'x', ${'a'.repeat(64)}, ${keyId}) returning chain_position`

describe('audit log in the database (0017)', () => {
  it('new records must name an HMAC key: a plain SHA-256 record is refused', async () => {
    expect(String(await asApiRolledBack((t) => record(t, 'sha256')))).toMatch(/keyed/)
    expect(String(await asApiRolledBack((t) => record(t, 'short')))).toMatch(/keyed/)
    expect(await asApiRolledBack((t) => record(t))).toEqual([{ chain_position: '1' }])
  })

  it('a checkpoint names an existing record of the organization with its hash; checkpoints are append-only', async () => {
    const wrongHash = await asApiRolledBack(async (t) => {
      await record(t)
      return t`insert into audit_checkpoints (organization_id, chain_position, record_hash) values (${ids.org_a!}, 1, ${'b'.repeat(64)})`
    })
    expect(String(wrongHash)).toMatch(/existing audit record/)
    // 0018: an empty chain's checkpoint holds the genesis hash.
    const meaningless = await asApiRolledBack((t) => t`insert into audit_checkpoints (organization_id, chain_position, record_hash) values (${ids.org_a!}, 0, ${'c'.repeat(64)})`)
    expect(String(meaningless)).toMatch(/genesis hash/)
    const changed = await asApiRolledBack(async (t) => {
      await record(t)
      await t`insert into audit_checkpoints (organization_id, chain_position, record_hash) values (${ids.org_a!}, 1, ${'a'.repeat(64)})`
      return t`update audit_checkpoints set chain_position = 0`
    })
    expect(String(changed)).toMatch(/permission denied/)
    const removed = await asApiRolledBack(async (t) => {
      await t`insert into audit_checkpoints (organization_id, chain_position, record_hash) values (${ids.org_a!}, 0, ${'0'.repeat(64)})`
      return t`delete from audit_checkpoints`
    })
    expect(String(removed)).toMatch(/permission denied/)
  })

  it('another organization\'s checkpoints cannot be written or seen', async () => {
    const other = await asApiRolledBack((t) => t`insert into audit_checkpoints (organization_id, chain_position, record_hash) values (${ids.org_b!}, 0, ${'0'.repeat(64)})`)
    expect(String(other)).toMatch(/row-level security/)
    expect(await withTenant(api, ids.org_b!, (t) => t`select id from audit_checkpoints where organization_id = ${ids.org_a!}`)).toEqual([])
  })

  it('even the owner cannot change, remove or truncate checkpoints', async () => {
    await expect(owner`truncate audit_checkpoints`).rejects.toThrow(/append-only/)
    let err: unknown
    await owner
      .begin(async (t) => {
        await t`insert into audit_checkpoints (organization_id, chain_position, record_hash) values (${ids.org_a!}, 0, ${'0'.repeat(64)})`
        err = await t
          .savepoint(async (s) => {
            await s`update audit_checkpoints set chain_position = 1 where organization_id = ${ids.org_a!}`.catch((e: Error) => {
              throw new Error(`update: ${e.message}`)
            })
          })
          .catch((e: Error) => e)
        expect(String(err)).toMatch(/update: .*append-only/)
        err = await t.savepoint((s) => s`delete from audit_checkpoints where organization_id = ${ids.org_a!}`).catch((e: Error) => e)
        throw new Error('rollback')
      })
      .catch((e: Error) => {
        if (e.message !== 'rollback') throw e
      })
    expect(String(err)).toMatch(/append-only/)
  })
})
