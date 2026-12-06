/**
 * The audit service against a real Postgres, API as the non-superuser role (Phase 1 Step 1.7, AC-27,
 * spec §14.3; decided 6 Dec 2026, a/a/a/a): a keyed hash chain written with each change, read by scope,
 * exported, verified and checkpointed; tampering by someone with database access but not the key is
 * reported. Tampering happens inside a superuser transaction that is rolled back, so the shared
 * development database keeps intact chains.
 */
import { createHash, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, ensureApiLoginRole, withTenant, type TransactionSql } from '@hola/db'
import { buildApp } from '../../app.ts'
import { inMemorySyncStore } from '../sync/store.ts'
import { createStaffLogin } from '../identity/service.ts'
import { client, PW, type Jar } from '../../test-support/http.ts'
import { auditKey, auditKeys, DEVELOPMENT_AUDIT_KEY, developmentAuditKeys, hmac, loadAuditKeys } from './keys.ts'
import { canonicalJson, verifyAuditChain, type ChainReport } from './service.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const ORIGIN = 'http://localhost:5173'
const run = randomBytes(3).toString('hex')
const owner = createDb(url, { max: 1 }).client
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_audittest'
apiUrl.password = 'hola_api_audittest_pw'
let api: ReturnType<typeof createDb>['client']
let app: ReturnType<typeof buildApp>
const ids: Record<string, string> = {}
const { call, session } = client(() => app, ORIGIN)
const jars: Record<string, Jar> = {}

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = createDb(apiUrl.toString(), { max: 4 }).client
  app = buildApp({
    sync: { store: inMemorySyncStore(), authenticate: async () => null },
    identity: {
      sql: api,
      config: { secret: 'test-secret-test-secret-test-secret-0123456789', baseURL: 'http://localhost:3001', trustedOrigins: [ORIGIN], rateLimit: false, breachedPasswordCheck: false },
      audit: { record: () => {} },
    },
  })
  await app.ready()
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name, login_code) values (${'Audit ' + org}, ${'u' + org + run}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    ids[`org_${org}`] = o!.id
    for (const p of org === 'a' ? ['a1', 'a2'] : ['b1']) {
      const [pr] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
        values (${o!.id}, ${le!.id}, ${p.toUpperCase() + run}, ${'Premises ' + p}, 'Retail Pharmacy') returning id`
      ids[`prem_${p}`] = pr!.id
    }
  }
  const people: Array<[string, 'a' | 'b', string, string | null, boolean]> = [
    ['owner_a', 'a', 'Owner', null, true],
    ['admin_a', 'a', 'System Administrator', null, true],
    ['gm_a1', 'a', 'General Manager', 'a1', true],
    ['cash_a1', 'a', 'Cashier', 'a1', false],
    ['owner_b', 'b', 'Owner', null, true],
  ]
  const identity = app.identity!
  for (const [k, org, role, prem, mfa] of people) {
    const [u] = await owner`insert into users (organization_id, full_name) values (${ids[`org_${org}`]!}, ${k}) returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id)
      values (${ids[`org_${org}`]!}, ${u!.id}, ${role}, ${prem ? ids[`prem_${prem}`]! : null})`
    ids[`user_${k}`] = u!.id
    const r = await createStaffLogin(
      { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false },
      { organizationId: ids[`org_${org}`]!, userId: u!.id, staffNumber: k.replace('_', '-'), name: k, password: PW },
    )
    jars[k] = await session(r.login, mfa)
  }
  // A staff member without a login, to suspend (AC-27).
  const [s] = await owner`insert into users (organization_id, full_name) values (${ids.org_a!}, 'Staff (demo)') returning id`
  await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${ids.org_a!}, ${s!.id}, 'Cashier', ${ids.prem_a1!})`
  ids.user_staff = s!.id

  // Changes through the API, each audited in its own transaction.
  const P = (p: string) => `/v1/organization/premises/${ids[`prem_${p}`]}`
  expect((await call('PATCH', P('a1'), { jar: jars.owner_a!, body: { region: 'Iringa (demo)' } })).statusCode).toBe(200)
  expect((await call('PATCH', P('a2'), { jar: jars.owner_a!, body: { region: 'Njombe (demo)' } })).statusCode).toBe(200)
  expect((await call('PATCH', P('b1'), { jar: jars.owner_b!, body: { region: 'Mbeya (demo)' } })).statusCode).toBe(200)
  expect(
    (await call('POST', `/v1/people/users/${ids.user_staff}/suspend`, { jar: jars.owner_a!, body: { reason: '=HYPERLINK("http://x") cash shortage (demo)' } })).statusCode,
  ).toBe(200)
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

type Event = { chainPosition: number; action: string; actorUserId: string; actorRole: string; premisesId: string | null; reason: string | null; correlationId: string | null; occurredAt: string; keyed: boolean }
const events = async (who: string, query = '') => call('GET', `/v1/audit/events${query}`, { jar: jars[who]! })
const list = async (who: string, query = '') => ((await events(who, query)).json() as { events: Event[]; nextBefore: number | null })

describe('writing (AC-27, spec §14.3)', () => {
  it('AC-27: a suspension records the actor, their role, the reason and the time; the request is its correlation id', async () => {
    const [e] = (await list('owner_a', '?action=user.suspended')).events
    expect(e).toMatchObject({ actorUserId: ids.user_owner_a, actorRole: 'Owner', reason: '=HYPERLINK("http://x") cash shortage (demo)', keyed: true })
    expect(e!.correlationId).toMatch(/^[0-9a-f-]{36}$/)
    expect(Date.now() - Date.parse(e!.occurredAt)).toBeLessThan(10 * 60_000)
  })

  it('new records are keyed with the server key, which the database does not hold', async () => {
    const rows = await owner`select distinct hash_key_id from audit_events where organization_id = ${ids.org_a!}`
    expect(rows.map((r) => r.hash_key_id)).toEqual([auditKeys().current.id])
  })

  it('the database refuses an unkeyed record and any change to the log, even from its owner', async () => {
    await expect(owner`insert into audit_events (organization_id, chain_position, record_hash, hash_key_id, action, entity_type, entity_id)
      values (${ids.org_a!}, 999, 'x', 'sha256', 'fake', 't', '1')`).rejects.toThrow(/keyed/)
    await expect(owner`update audit_events set reason = 'x' where organization_id = ${ids.org_a!}`).rejects.toThrow(/append-only/)
    await expect(owner`delete from audit_events where organization_id = ${ids.org_a!}`).rejects.toThrow(/append-only/)
    await expect(withTenant(api, ids.org_a!, (t) => t`update audit_events set reason = 'x'`)).rejects.toThrow(/permission denied|append-only/)
    await expect(withTenant(api, ids.org_a!, (t) => t`delete from audit_events`)).rejects.toThrow(/permission denied|append-only/)
  })
})

describe('reading (decision 3a)', () => {
  it('an Owner and a System Administrator read the whole organization, newest first, paged', async () => {
    for (const who of ['owner_a', 'admin_a']) {
      const all = (await list(who)).events
      expect(all.map((e) => e.action)).toEqual(expect.arrayContaining(['premises.updated', 'user.suspended']))
      expect(all.map((e) => e.chainPosition)).toEqual([...all.map((e) => e.chainPosition)].sort((x, y) => y - x))
    }
    const first = await list('owner_a', '?limit=1')
    expect(first.events).toHaveLength(1)
    const next = await list('owner_a', `?limit=1&before=${first.nextBefore}`)
    expect(next.events[0]!.chainPosition).toBeLessThan(first.events[0]!.chainPosition)
  })

  it('filters by actor, premises, action and business day', async () => {
    expect((await list('owner_a', `?premisesId=${ids.prem_a2}`)).events.map((e) => e.premisesId)).toEqual([ids.prem_a2])
    expect((await list('owner_a', `?actorUserId=${ids.user_gm_a1}`)).events).toEqual([])
    expect((await list('owner_a', '?from=2000-01-01&to=2000-01-02')).events).toEqual([])
    expect((await events('owner_a', '?from=2026-02-31')).statusCode).toBe(400)
    expect((await events('owner_a', '?limit=500')).statusCode).toBe(400)
  })

  it('a General Manager reads only their premises\' events; a Cashier reads nothing; another organization\'s events are never shown', async () => {
    const gm = (await list('gm_a1')).events
    expect(gm.length).toBeGreaterThan(0)
    expect(new Set(gm.map((e) => e.premisesId))).toEqual(new Set([ids.prem_a1]))
    expect((await list('gm_a1', `?premisesId=${ids.prem_a2}`)).events).toEqual([])
    expect((await events('cash_a1')).statusCode).toBe(403)
    const b = (await list('owner_b')).events
    expect(b.every((e) => e.premisesId === null || e.premisesId === ids.prem_b1)).toBe(true)
    expect(b.some((e) => e.action === 'user.suspended')).toBe(false)
  })
})

describe('export, verification and checkpoints', () => {
  it('an export is CSV with formulas neutralised, for an Owner or System Administrator only, and is itself audited', async () => {
    expect((await call('GET', '/v1/audit/events.csv', { jar: jars.gm_a1! })).statusCode).toBe(403)
    const res = await call('GET', '/v1/audit/events.csv?action=user.suspended', { jar: jars.admin_a! })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toMatch(/text\/csv/)
    const [header, row] = res.body.trim().split('\r\n')
    expect(header).toBe('chainPosition,occurredAt,actorUserId,actorRole,premisesId,terminalId,action,entityType,entityId,reason,correlationId,recordHash,keyed')
    expect(row).toContain(`"'=HYPERLINK(""http://x"") cash shortage (demo)"`)
    const [exported] = (await list('owner_a', '?action=audit.exported')).events
    expect(exported).toMatchObject({ actorUserId: ids.user_admin_a, actorRole: 'System Administrator' })
  })

  it('verification walks the chain and is recorded; a checkpoint records the head', async () => {
    expect((await call('POST', '/v1/audit/verify', { jar: jars.gm_a1! })).statusCode).toBe(403)
    const v = (await call('POST', '/v1/audit/verify', { jar: jars.owner_a! })).json() as ChainReport
    expect(v).toMatchObject({ ok: true, checkpoints: 0 })
    expect((await call('POST', '/v1/audit/checkpoints', { jar: jars.gm_a1! })).statusCode).toBe(403)
    const cp = await call('POST', '/v1/audit/checkpoints', { jar: jars.owner_a! })
    expect(cp.statusCode).toBe(201)
    const { checkpoint } = cp.json() as { checkpoint: { position: number; hash: string } }
    expect(checkpoint.position).toBeGreaterThan(0)
    const after = (await call('POST', '/v1/audit/verify', { jar: jars.owner_a! })).json() as ChainReport
    expect(after).toMatchObject({ ok: true, checkpoints: 1 })
    expect((await list('owner_a', '?action=audit.checkpoint_recorded')).events).toHaveLength(1)
    expect((await list('owner_a', '?action=audit.verified')).events).toHaveLength(2)
  })
})

describe('tampering by someone with database access but not the key (guide: superuser-inserted fake)', () => {
  /** Tampers inside a superuser transaction with triggers off, verifies, and rolls everything back. */
  async function tampered(work: (t: TransactionSql) => Promise<unknown>, keys = auditKeys()): Promise<ChainReport> {
    let report: ChainReport | undefined
    await owner
      .begin(async (t: TransactionSql) => {
        await t`set local session_replication_role = replica`
        await work(t)
        report = await verifyAuditChain(t, ids.org_a!, keys)
        throw new Error('rollback')
      })
      .catch((e: Error) => {
        if (e.message !== 'rollback') throw e
      })
    return report!
  }
  const head = async () =>
    (await owner`select chain_position, record_hash, to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
      from audit_events where organization_id = ${ids.org_a!} order by chain_position desc limit 1`)[0]!
  const fakeFields = (position: number, previous: string, at: string) => ({
    organizationId: ids.org_a!,
    chainPosition: position,
    previousHash: previous,
    occurredAt: at,
    actorUserId: ids.user_owner_a!,
    actorRole: 'Owner',
    premisesId: null,
    action: 'user.reactivated',
    entityType: 'user',
    entityId: ids.user_staff!,
    reason: 'forged (test)',
    correlationId: null,
    beforeHash: null,
    afterHash: null,
  })
  const insertFake = (t: TransactionSql, f: ReturnType<typeof fakeFields>, hash: string, keyId: string) =>
    t`insert into audit_events (organization_id, chain_position, previous_hash, record_hash, hash_key_id, occurred_at, actor_user_id, actor_role,
        action, entity_type, entity_id, reason)
      values (${f.organizationId}, ${f.chainPosition}, ${f.previousHash}, ${hash}, ${keyId}, ${f.occurredAt}::timestamptz, ${f.actorUserId}, 'Owner',
        ${f.action}, ${f.entityType}, ${f.entityId}, ${f.reason})`

  it('the untampered chain verifies', async () => {
    expect(await tampered(async () => {})).toMatchObject({ ok: true })
  })

  it('an edited record is reported at its position', async () => {
    const [mid] = await owner`select chain_position from audit_events where organization_id = ${ids.org_a!} and action = 'user.suspended'`
    const report = await tampered((t) => t`update audit_events set reason = 'nothing happened' where organization_id = ${ids.org_a!} and action = 'user.suspended'`)
    expect(report).toMatchObject({ ok: false, reason: 'hash', brokenAt: Number(mid!.chain_position) })
  })

  it('a fake appended with a correctly recomputed plain SHA-256 is a downgrade', async () => {
    const h = await head()
    const f = fakeFields(Number(h.chain_position) + 1, h.record_hash, h.at)
    const report = await tampered((t) => insertFake(t, f, createHash('sha256').update(canonicalJson(f)).digest('hex'), 'sha256'))
    expect(report).toMatchObject({ ok: false, reason: 'downgrade', brokenAt: f.chainPosition })
  })

  it('a fake claiming the server key but signed with another key is reported', async () => {
    const h = await head()
    const k = auditKeys().current
    const f = { ...fakeFields(Number(h.chain_position) + 1, h.record_hash, h.at), terminalId: null, hashKeyId: k.id }
    const forged = hmac(auditKey('an attacker who has the database but not the key'), canonicalJson(f))
    const report = await tampered((t) => insertFake(t, f, forged, k.id))
    expect(report).toMatchObject({ ok: false, reason: 'hash', brokenAt: f.chainPosition })
  })

  it('a removed record leaves a gap; records removed from the end are caught by the checkpoint', async () => {
    const [cp] = await owner`select max(chain_position) as p from audit_checkpoints where organization_id = ${ids.org_a!}`
    const gap = await tampered((t) => t`delete from audit_events where organization_id = ${ids.org_a!} and chain_position = 2`)
    expect(gap).toMatchObject({ ok: false, reason: 'gap', brokenAt: 2 })
    const cut = await tampered((t) => t`delete from audit_events where organization_id = ${ids.org_a!} and chain_position >= ${cp!.p}`)
    expect(cut).toMatchObject({ ok: false, reason: 'truncated' })
  })

  it('a checkpoint that does not match the chain is reported', async () => {
    const report = await tampered((t) => t`insert into audit_checkpoints (organization_id, chain_position, record_hash) values (${ids.org_a!}, 1, ${'f'.repeat(64)})`)
    expect(report).toMatchObject({ ok: false, reason: 'checkpoint_mismatch', brokenAt: 1 })
  })

  it('the whole chain rewritten as plain SHA-256, checkpoints removed, is still reported (security review of Step 1.7)', async () => {
    const plainChain = async (t: TransactionSql) => {
      await t`delete from audit_checkpoints where organization_id = ${ids.org_a!}`
      await t`delete from audit_events where organization_id = ${ids.org_a!}`
      let previous = '0'.repeat(64)
      for (const position of [1, 2]) {
        const f = fakeFields(position, previous, '2026-12-06T08:00:00.000Z')
        const hash = createHash('sha256').update(canonicalJson(f)).digest('hex')
        await insertFake(t, f, hash, 'sha256')
        previous = hash
      }
    }
    expect(await tampered(plainChain)).toMatchObject({ ok: false, reason: 'downgrade', brokenAt: 1 })
    // Only a development database holding records from before 0017 may accept plain records.
    expect(await tampered(plainChain, developmentAuditKeys(true))).toMatchObject({ ok: true, length: 2 })
  })
})

describe('keys (security review of Step 1.7)', () => {
  it('production refuses a missing key, the development key and legacy plain records', () => {
    expect(() => loadAuditKeys(true, {})).toThrow(/AUDIT_HMAC_KEY is not set/)
    expect(() => loadAuditKeys(true, { AUDIT_HMAC_KEY: DEVELOPMENT_AUDIT_KEY })).toThrow(/development key/)
    expect(() => loadAuditKeys(true, { AUDIT_HMAC_KEY: 'x'.repeat(40), AUDIT_ALLOW_PLAIN_SHA256: 'true' })).toThrow(/development databases only/)
    expect(loadAuditKeys(true, { AUDIT_HMAC_KEY: 'x'.repeat(40) })).toMatchObject({ allowPlainSha256: false })
    expect(loadAuditKeys(false, {})).toMatchObject({ allowPlainSha256: false })
  })
})
