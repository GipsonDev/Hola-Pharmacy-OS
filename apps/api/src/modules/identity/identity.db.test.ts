/**
 * Authentication against a real Postgres, with the API connected as a non-superuser
 * login role (ADR 0004, Phase 1 Step 1.2). Needs DATABASE_URL (migration owner) and
 * migrations applied. Covers AC-01, AC-02 and the ADR's sign-in, MFA, lockout and
 * session rules.
 */
import { createHmac, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { LightMyRequestResponse } from 'fastify'
import { createDb, ensureApiLoginRole } from '@hola/db'
import { buildApp } from '../../app.ts'
import { inMemorySyncStore } from '../sync/store.ts'
import type { AuthAuditEvent } from './audit.ts'
import { createStaffLogin } from './service.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const ORIGIN = 'http://localhost:5173'
const PW = 'correct horse battery staple'
const run = randomBytes(3).toString('hex') // unique names per run, so the suite can re-run on the same database
const owner = createDb(url, { max: 1 }).client
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_apitest'
apiUrl.password = 'hola_api_apitest_pw'

let api: ReturnType<typeof createDb>['client']
let app: ReturnType<typeof buildApp>
const events: AuthAuditEvent[] = []
let clock: Date | null = null
const ids: Record<string, string> = {}

// ------------------------------------------------------------------ helpers
type Jar = Map<string, string>
function absorb(jar: Jar, res: LightMyRequestResponse) {
  const raw = res.headers['set-cookie']
  for (const c of Array.isArray(raw) ? raw : raw ? [String(raw)] : []) {
    const [nv, ...attrs] = c.split(';')
    const i = nv!.indexOf('=')
    const name = nv!.slice(0, i).trim()
    const value = nv!.slice(i + 1)
    if (!value || attrs.some((a) => /max-age=0/i.test(a))) jar.delete(name)
    else jar.set(name, value)
  }
  return jar
}
const cookieHeader = (jar: Jar) => [...jar].map(([k, v]) => `${k}=${v}`).join('; ')

type CallOpts = { jar?: Jar; body?: object; origin?: string | null; ip?: string; headers?: Record<string, string>; on?: ReturnType<typeof buildApp> }
const call = (method: 'GET' | 'POST', path: string, opts: CallOpts = {}) =>
  (opts.on ?? app)
    .inject({
      method,
      url: path,
      remoteAddress: opts.ip ?? '10.0.0.1',
      headers: {
        ...(opts.origin === null ? {} : { origin: opts.origin ?? ORIGIN }),
        ...(opts.jar?.size ? { cookie: cookieHeader(opts.jar) } : {}),
        ...opts.headers,
      },
      ...(opts.body ? { payload: opts.body } : {}),
    })
    .then((res) => {
      if (opts.jar) absorb(opts.jar, res)
      return res
    })

const signIn = async (username: string, password = PW) => {
  const jar: Jar = new Map()
  const res = await call('POST', '/v1/auth/sign-in/username', { jar, body: { username, password } })
  return { res, jar }
}

function totp(base32: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const ch of base32.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0')
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)))
  const h = createHmac('sha1', key).update(counter).digest()
  const o = h[h.length - 1]! & 0xf
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

/** Test fixture only: removes a user's MFA and any lock counters so a test can start from scratch. */
const resetMfa = async (username: string) => {
  const user = owner`(select id from auth."user" where username = ${username})`
  await owner`delete from auth.two_factor where user_id = ${user}`
  await owner`delete from auth.login_failure where user_id = ${user}`
  await owner`delete from auth.mfa_recovery_failure where user_id = ${user}`
  await owner`update auth."user" set two_factor_enabled = false where username = ${username}`
}

/** Signs in, enrols TOTP, returns the secret, backup codes and a jar with a full (MFA) session. */
async function enrolMfa(username: string) {
  await resetMfa(username)
  const { jar } = await signIn(username)
  const enable = await call('POST', '/v1/auth/two-factor/enable', { jar, body: { password: PW } })
  expect(enable.statusCode).toBe(200)
  const { totpURI, backupCodes } = enable.json() as { totpURI: string; backupCodes: string[] }
  const secret = new URL(totpURI).searchParams.get('secret')!
  const verify = await call('POST', '/v1/auth/two-factor/verify-totp', { jar, body: { code: totp(secret) } })
  expect(verify.statusCode).toBe(200)
  return { secret, backupCodes, jar }
}

async function signInWithMfa(username: string, secret: string) {
  const { res, jar } = await signIn(username)
  expect(res.json()).toMatchObject({ twoFactorRedirect: true })
  const done = await call('POST', '/v1/auth/two-factor/verify-totp', { jar, body: { code: totp(secret) } })
  expect(done.statusCode).toBe(200)
  return jar
}

const lockOut = async (username: string) => {
  for (let i = 0; i < 5; i++) await signIn(username, 'wrong password ' + i)
}

// ------------------------------------------------------------------ fixtures
beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = createDb(apiUrl.toString(), { max: 4 }).client
  app = buildApp({
    sync: { store: inMemorySyncStore(), authenticate: async () => null },
    identity: {
      sql: api,
      config: { secret: 'test-secret-test-secret-test-secret-0123456789', baseURL: 'http://localhost:3001', trustedOrigins: [ORIGIN], rateLimit: false, breachedPasswordCheck: false },
      audit: { record: (e) => events.push(e) },
      now: () => clock ?? new Date(),
    },
  })
  await app.ready()

  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name, login_code) values (${`Auth API org ${org} ${run}`}, ${org + run}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, ${'LE ' + org}) returning id`
    ids[`org_${org}`] = o!.id
    for (const p of org === 'a' ? ['a1', 'a2'] : ['b1']) {
      const [pr] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
        values (${o!.id}, ${le!.id}, ${p.toUpperCase() + run}, ${'Premises ' + p}, 'Retail Pharmacy') returning id`
      ids[`prem_${p}`] = pr!.id
    }
  }
  const people: Array<[key: string, org: 'a' | 'b', role: string, premises: string | null]> = [
    ['owner_a', 'a', 'Owner', null],
    ['gm_a1', 'a', 'General Manager', 'a1'],
    ['cash_a1', 'a', 'Cashier', 'a1'],
    ['cash_a2', 'a', 'Cashier', 'a2'],
    ['cash_b1', 'b', 'Cashier', 'b1'],
  ]
  const identity = app.identity!
  for (const [key, org, role, prem] of people) {
    const [u] = await owner`insert into users (organization_id, full_name) values (${ids[`org_${org}`]!}, ${key}) returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id)
      values (${ids[`org_${org}`]!}, ${u!.id}, ${role}, ${prem ? ids[`prem_${prem}`]! : null})`
    ids[`user_${key}`] = u!.id
    await createStaffLogin(
      { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false },
      { organizationId: ids[`org_${org}`]!, userId: u!.id, staffNumber: key.replace('_', '-'), name: key, password: PW },
    ).then((r) => (ids[`login_${key}`] = r.login))
  }
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

beforeEach(() => {
  events.length = 0
  clock = null
})

/** The stored login of a fixture user: "<organization login code>.<staff number>". */
const uname = (key: string) => ids[`login_${key}`]!
/** A well-formed login that belongs to nobody. */
const NOBODY = `zz${run}.nobody`

// ------------------------------------------------------------------ tests
describe('database role', () => {
  it('the API connects as a role that is not superuser and cannot bypass RLS', async () => {
    const [me] = await api`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`
    expect(me).toEqual({ rolsuper: false, rolbypassrls: false })
  })
})

describe('sign-in (ADR 0004 §1)', () => {
  it('only the Better Auth endpoints we use exist: sign-up, username lookup and profile edits are 404', async () => {
    expect((await call('POST', '/v1/auth/sign-up/email', { body: { email: `x-${run}@example.com`, password: PW, name: 'X' } })).statusCode).toBe(404)
    expect((await call('POST', '/v1/auth/is-username-available', { body: { username: uname('cash_a1') } })).statusCode).toBe(404)
    const { jar } = await signIn(uname('cash_a1'))
    expect((await call('POST', '/v1/auth/update-user', { jar, body: { username: `renamed-${run}` } })).statusCode).toBe(404)
    expect((await call('POST', '/v1/auth/two-factor/disable', { jar, body: { password: PW } })).statusCode).toBe(404)
    expect((await call('GET', '/v1/auth/get-session', { jar })).statusCode).toBe(200)
  })

  it('a staff number signs in and gets a strict, secure, httpOnly session cookie', async () => {
    const { res, jar } = await signIn(uname('cash_a1'))
    expect(res.statusCode).toBe(200)
    const cookie = String(res.headers['set-cookie'])
    expect(cookie).toMatch(/^hola\.session_token=/)
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/Secure/i)
    expect(cookie).toMatch(/SameSite=Strict/i)
    const me = await call('GET', '/v1/me', { jar })
    expect(me.json()).toMatchObject({ user: { id: ids.user_cash_a1 }, organizationId: ids.org_a, roles: ['Cashier'] })
    expect(events.map((e) => e.action)).toContain('auth.sign_in.success')
  })

  it('a wrong password and an unknown user get the same answer', async () => {
    const wrong = await signIn(uname('cash_a1'), 'not the password')
    const unknown = await signIn(NOBODY, 'not the password')
    expect(wrong.res.statusCode).toBe(401)
    expect(unknown.res.statusCode).toBe(401)
    expect(wrong.res.json()).toEqual(unknown.res.json())
  })
})

describe('AC-01 tenant isolation', () => {
  it('a user never sees another organization, whatever ids the request carries', async () => {
    const { jar } = await signIn(uname('cash_b1'))
    const me = await call('GET', `/v1/me?organizationId=${ids.org_a}`, { jar })
    expect(me.json()).toMatchObject({ organizationId: ids.org_b })
    const other = await call('GET', `/v1/me/premises/${ids.prem_a1}`, { jar })
    expect(other.statusCode).toBe(404)
    expect(JSON.stringify(other.json())).not.toContain('Premises a1')
  })

  it('another organization cannot unlock our users (their id is invisible)', async () => {
    const { jar } = await enrolMfa(uname('gm_a1'))
    const res = await call('POST', `/v1/identity/users/${ids.user_cash_b1}/unlock`, { jar, body: { reason: 'cross-tenant attempt' } })
    expect(res.statusCode).toBe(404)
  })
})

describe('AC-02 premises scoping', () => {
  it('a cashier may use their own premises only; changing the id in the request does not widen it', async () => {
    const { jar } = await signIn(uname('cash_a1'))
    const own = await call('GET', `/v1/me/premises/${ids.prem_a1}`, { jar })
    expect(own.statusCode).toBe(200)
    expect(own.json()).toMatchObject({ premises: { id: ids.prem_a1 }, roles: ['Cashier'] })
    const other = await call('GET', `/v1/me/premises/${ids.prem_a2}`, { jar })
    expect(other.statusCode).toBe(403)
    expect(other.json()).toMatchObject({ error: { code: 'premises_not_permitted' } })
  })
})

describe('MFA for privileged roles', () => {
  it('an Owner without MFA can only see who they are until they enrol', async () => {
    const { jar } = await signIn(uname('owner_a'))
    const me = await call('GET', '/v1/me', { jar })
    expect(me.json()).toMatchObject({ mfa: { required: true, enabled: false } })
    const blocked = await call('GET', `/v1/me/premises/${ids.prem_a2}`, { jar })
    expect(blocked.statusCode).toBe(403)
    expect(blocked.json()).toMatchObject({ error: { code: 'mfa_enrolment_required' } })

    const { secret, jar: mfaJar } = await enrolMfa(uname('owner_a'))
    expect((await call('GET', `/v1/me/premises/${ids.prem_a2}`, { jar: mfaJar })).statusCode).toBe(200)

    // After enrolment the password alone gives no session.
    const pwOnly = await signIn(uname('owner_a'))
    expect(pwOnly.res.json()).toMatchObject({ twoFactorRedirect: true })
    expect((await call('GET', '/v1/me', { jar: pwOnly.jar })).statusCode).toBe(401)
    expect(events.map((e) => e.action)).toContain('auth.sign_in.mfa_pending')
    ids.owner_secret = secret
    const full = await signInWithMfa(uname('owner_a'), secret)
    expect((await call('GET', '/v1/me', { jar: full })).json()).toMatchObject({ mfa: { required: true, enabled: true } })
  })
})

describe('lockout and unlock (ADR 0004 condition d)', () => {
  it('5 wrong passwords lock the account for 15 minutes, with the same answer as a wrong password', async () => {
    await lockOut(uname('cash_a2'))
    const right = await signIn(uname('cash_a2'))
    expect(right.res.statusCode).toBe(401)
    expect(right.res.json()).toEqual((await signIn(NOBODY)).res.json())
    expect(events.filter((e) => e.action === 'auth.lockout')).toHaveLength(1)
    const [row] = await owner`select locked_until > now() + interval '14 minutes' as long_enough from auth.login_failure
      where user_id = (select id from auth."user" where username = ${uname('cash_a2')})`
    expect(row!.long_enough).toBe(true)

    // The lock expires on its own.
    await owner`update auth.login_failure set locked_until = now() - interval '1 second'
      where user_id = (select id from auth."user" where username = ${uname('cash_a2')})`
    expect((await signIn(uname('cash_a2'))).res.statusCode).toBe(200)
  })

  it('a General Manager unlocks a cashier at their premises, with a reason in the auth log', async () => {
    const gm = await enrolMfa(uname('gm_a1'))
    await lockOut(uname('cash_a1'))
    expect((await signIn(uname('cash_a1'))).res.statusCode).toBe(401)

    expect((await call('POST', `/v1/identity/users/${ids.user_cash_a1}/unlock`, { jar: gm.jar, body: {} })).statusCode).toBe(400) // reason required
    expect((await call('POST', `/v1/identity/users/${ids.user_cash_a1}/unlock`, { jar: gm.jar, body: { reason: 'forgot' }, origin: null })).statusCode).toBe(403) // no Origin
    const ok = await call('POST', `/v1/identity/users/${ids.user_cash_a1}/unlock`, { jar: gm.jar, body: { reason: 'Cashier forgot password, identity checked' } })
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toEqual({ unlocked: true, wasLocked: true })
    expect(events.find((e) => e.action === 'auth.unlock')).toMatchObject({
      actorUserId: ids.user_gm_a1,
      userId: ids.user_cash_a1,
      organizationId: ids.org_a,
      reason: 'Cashier forgot password, identity checked',
    })
    expect((await signIn(uname('cash_a1'))).res.statusCode).toBe(200)

    // Outside their premises, or an Owner: refused.
    expect((await call('POST', `/v1/identity/users/${ids.user_cash_a2}/unlock`, { jar: gm.jar, body: { reason: 'not mine' } })).statusCode).toBe(403)
    expect((await call('POST', `/v1/identity/users/${ids.user_owner_a}/unlock`, { jar: gm.jar, body: { reason: 'owner' } })).statusCode).toBe(403)
  })

  it('a cashier cannot unlock anyone', async () => {
    const { jar } = await signIn(uname('cash_a2'))
    const res = await call('POST', `/v1/identity/users/${ids.user_cash_a1}/unlock`, { jar, body: { reason: 'helping a colleague' } })
    expect(res.statusCode).toBe(403)
  })

  it('an Owner unlocks themselves with MFA recovery: TOTP, then a single-use backup code', async () => {
    const owner_ = uname('owner_a')
    const { secret, backupCodes } = await enrolMfa(owner_) // fresh enrolment for this test
    await lockOut(owner_)
    expect((await signIn(owner_)).res.statusCode).toBe(401)

    const wrong = await call('POST', '/v1/auth-recovery/owner-unlock', { body: { identifier: owner_, code: '000000' }, ip: '10.0.1.1' })
    expect(wrong.statusCode).toBe(401)
    expect(wrong.json()).toMatchObject({ error: { code: 'recovery_failed' } })
    const ok = await call('POST', '/v1/auth-recovery/owner-unlock', { body: { identifier: owner_, code: totp(secret) }, ip: '10.0.1.1' })
    expect(ok.statusCode).toBe(200)
    expect(events.map((e) => e.action)).toContain('auth.unlock.mfa_recovery')
    expect((await signInWithMfa(owner_, secret)).size).toBeGreaterThan(0)

    await lockOut(owner_)
    const backup = backupCodes[0]!
    expect((await call('POST', '/v1/auth-recovery/owner-unlock', { body: { identifier: owner_, code: backup }, ip: '10.0.1.2' })).statusCode).toBe(200)
    await lockOut(owner_)
    expect((await call('POST', '/v1/auth-recovery/owner-unlock', { body: { identifier: owner_, code: backup }, ip: '10.0.1.2' })).statusCode).toBe(401) // used up
  })

  it('MFA recovery is only for Owners, and looks the same when refused', async () => {
    const gm = uname('gm_a1')
    const { secret } = await enrolMfa(gm)
    const res = await call('POST', '/v1/auth-recovery/owner-unlock', { body: { identifier: gm, code: totp(secret) }, ip: '10.0.2.1' })
    expect(res.statusCode).toBe(401)
    const unknown = await call('POST', '/v1/auth-recovery/owner-unlock', { body: { identifier: NOBODY, code: '123456' }, ip: '10.0.2.1' })
    expect(unknown.json()).toEqual(res.json())
  })

  it('MFA recovery is rate-limited per address', async () => {
    const codes = []
    for (let i = 0; i < 6; i++)
      codes.push((await call('POST', '/v1/auth-recovery/owner-unlock', { body: { identifier: NOBODY, code: '123456' }, ip: '10.0.3.1' })).statusCode)
    expect(codes.slice(0, 5)).toEqual([401, 401, 401, 401, 401])
    expect(codes[5]).toBe(429)
  })
})

describe('sessions (ADR 0004 §1)', () => {
  it('sign-out ends the session', async () => {
    const { jar } = await signIn(uname('cash_a2'))
    expect((await call('GET', '/v1/me', { jar })).statusCode).toBe(200)
    const before = new Map(jar)
    await call('POST', '/v1/auth/sign-out', { jar })
    expect((await call('GET', '/v1/me', { jar: before })).statusCode).toBe(401)
  })

  it('a session idle for more than an hour has expired', async () => {
    const { jar } = await signIn(uname('cash_a2'))
    await owner`update auth.session set expires_at = now() - interval '1 second'
      where user_id = (select id from auth."user" where username = ${uname('cash_a2')})`
    expect((await call('GET', '/v1/me', { jar })).statusCode).toBe(401)
  })

  it('no session lasts more than 12 hours, even when kept active', async () => {
    const { jar } = await signIn(uname('cash_a2'))
    clock = new Date(Date.now() + 12 * 3_600_000 + 60_000)
    const res = await call('GET', '/v1/me', { jar })
    expect(res.statusCode).toBe(401)
    expect(res.json()).toMatchObject({ error: { code: 'session_expired' } })
    clock = null
    expect((await call('GET', '/v1/me', { jar })).statusCode).toBe(401) // and it was deleted
  })

  it('a suspended user loses their sessions at once and cannot sign in again', async () => {
    const { jar } = await signIn(uname('cash_a2'))
    await owner`update users set status = 'Suspended' where id = ${ids.user_cash_a2!}`
    try {
      expect((await call('GET', '/v1/me', { jar })).statusCode).toBe(401)
      const [n] = await owner`select count(*)::int as n from auth.session where user_id = (select id from auth."user" where username = ${uname('cash_a2')})`
      expect(n!.n).toBe(0)
      const again = await signIn(uname('cash_a2'))
      expect(again.res.statusCode).toBe(401)
      expect(events.map((e) => e.action)).toContain('auth.sign_in.refused_inactive')
    } finally {
      await owner`update users set status = 'Active' where id = ${ids.user_cash_a2!}`
    }
  })
})

describe('review of Step 1.2: fixes', () => {
  it('finding 3: "trust this device" is refused, so MFA can never be skipped', async () => {
    const { secret } = await enrolMfa(uname('owner_a'))
    const { jar } = await signIn(uname('owner_a'))
    const res = await call('POST', '/v1/auth/two-factor/verify-totp', { jar, body: { code: totp(secret), trustDevice: true } })
    expect(res.statusCode).toBe(400)
    expect(res.json()).toMatchObject({ code: 'TRUST_DEVICE_NOT_ALLOWED' })
    expect(String(res.headers['set-cookie'] ?? '')).not.toMatch(/trust_device/)
    expect((await call('GET', '/v1/me', { jar })).statusCode).toBe(401)
  })

  it('finding 4: /v1/auth endpoints apply suspension and the 12-hour limit too', async () => {
    const { jar } = await signIn(uname('cash_a2'))
    await owner`update users set status = 'Suspended' where id = ${ids.user_cash_a2!}`
    try {
      const res = await call('POST', '/v1/auth/change-password', { jar, body: { currentPassword: PW, newPassword: 'another long password 1' } })
      expect(res.statusCode).toBe(401)
      const [n] = await owner`select count(*)::int as n from auth.session where user_id = (select id from auth."user" where username = ${uname('cash_a2')})`
      expect(n!.n).toBe(0)
    } finally {
      await owner`update users set status = 'Active' where id = ${ids.user_cash_a2!}`
    }
    const again = await signIn(uname('cash_a2'))
    await owner`update auth.session set created_at = now() - interval '13 hours'
      where user_id = (select id from auth."user" where username = ${uname('cash_a2')})`
    expect((await call('GET', '/v1/auth/get-session', { jar: again.jar })).statusCode).toBe(401)
  })

  it('finding 5: a parallel burst of guesses cannot get past the lockout', async () => {
    const victim = uname('cash_a2')
    const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => signIn(victim, 'parallel guess ' + i)))
    expect(burst.every((b) => b.res.statusCode === 401)).toBe(true)
    // At most 5 attempts reached the password check; the rest were refused as locked.
    expect(events.filter((e) => e.action === 'auth.sign_in.failure').length).toBeLessThanOrEqual(5)
    expect(events.filter((e) => e.action === 'auth.sign_in.refused_locked').length).toBeGreaterThanOrEqual(7)
    expect((await signIn(victim)).res.statusCode).toBe(401) // the right password is refused while locked
    await owner`delete from auth.login_failure where user_id = (select id from auth."user" where username = ${victim})`
  })

  it('finding 2: failed recovery attempts lock recovery only, never the Owner\'s normal TOTP sign-in', async () => {
    const { secret } = await enrolMfa(uname('owner_a'))
    await owner`delete from auth.mfa_recovery_failure where user_id = (select id from auth."user" where username = ${uname('owner_a')})`
    for (let i = 0; i < 5; i++)
      await call('POST', '/v1/auth-recovery/owner-unlock', { body: { identifier: uname('owner_a'), code: '000000' }, ip: `10.0.4.${i}` })
    // Recovery is now locked, even with a correct code…
    expect((await call('POST', '/v1/auth-recovery/owner-unlock', { body: { identifier: uname('owner_a'), code: totp(secret) }, ip: '10.0.4.9' })).statusCode).toBe(401)
    // …but the Owner still signs in normally with password + TOTP.
    expect((await call('GET', '/v1/me', { jar: await signInWithMfa(uname('owner_a'), secret) })).statusCode).toBe(200)
    await owner`delete from auth.mfa_recovery_failure where user_id = (select id from auth."user" where username = ${uname('owner_a')})`
  })

  it('finding 7: a backup code works once, even when sent twice at the same moment', async () => {
    const { backupCodes } = await enrolMfa(uname('owner_a'))
    await lockOut(uname('owner_a'))
    const code = backupCodes[1]!
    const [a, b] = await Promise.all([
      call('POST', '/v1/auth-recovery/owner-unlock', { body: { identifier: uname('owner_a'), code }, ip: '10.0.5.1' }),
      call('POST', '/v1/auth-recovery/owner-unlock', { body: { identifier: uname('owner_a'), code }, ip: '10.0.5.2' }),
    ])
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 401])
  })

  it('finding 8: recovery refusals take the same minimum time whether or not the account exists', async () => {
    const t0 = Date.now()
    await call('POST', '/v1/auth-recovery/owner-unlock', { body: { identifier: NOBODY, code: '123456' }, ip: '10.0.6.1' })
    expect(Date.now() - t0).toBeGreaterThanOrEqual(590)
  })

  it('finding 1: the sign-in rate limit is per real client address and ignores spoofed headers', async () => {
    const limited = buildApp({
      sync: { store: inMemorySyncStore(), authenticate: async () => null },
      identity: {
        sql: api,
        config: { secret: 'test-secret-test-secret-test-secret-0123456789', baseURL: 'http://localhost:3001', trustedOrigins: [ORIGIN], rateLimit: true, breachedPasswordCheck: false },
        audit: { record: () => {} },
      },
    })
    await limited.ready()
    // A malformed username is refused before any password hashing, but still counts towards the
    // limit: keeps all requests well inside Better Auth's 10-second window even on a slow machine.
    const FAST_REJECT = { username: 'x', password: 'wrong password here' }
    try {
      const ip = `10.7.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
      const codes: number[] = []
      for (let i = 0; i < 5; i++) {
        const res = await call('POST', '/v1/auth/sign-in/username', {
          on: limited,
          ip,
          headers: { 'x-forwarded-for': `203.0.113.${i}` }, // a different spoofed address each time
          body: FAST_REJECT,
        })
        codes.push(res.statusCode)
      }
      expect(codes.slice(0, 3)).toEqual([422, 422, 422])
      expect(codes.slice(3)).toEqual([429, 429]) // spoofing did not create new buckets
      const other = await call('POST', '/v1/auth/sign-in/username', {
        on: limited,
        ip: `10.8.${Math.floor(Math.random() * 250)}.1`,
        body: FAST_REJECT,
      })
      expect(other.statusCode).toBe(422) // another client is not blocked by the first one
    } finally {
      await limited.close()
    }
  })
})

describe('re-review of Step 1.2 (N3)', () => {
  it('the endpoints that hand out the TOTP secret or new backup codes do not exist', async () => {
    const { jar } = await enrolMfa(uname('gm_a1'))
    expect((await call('POST', '/v1/auth/two-factor/get-totp-uri', { jar, body: { password: PW } })).statusCode).toBe(404)
    expect((await call('POST', '/v1/auth/two-factor/generate-backup-codes', { jar, body: { password: PW } })).statusCode).toBe(404)
  })

  it('wrong passwords on change-password count towards the account lockout', async () => {
    const victim = uname('cash_a2')
    await owner`delete from auth.login_failure where user_id = (select id from auth."user" where username = ${victim})`
    const { jar } = await signIn(victim)
    const answers = []
    for (let i = 0; i < 6; i++)
      answers.push(await call('POST', '/v1/auth/change-password', { jar, body: { currentPassword: 'wrong ' + i, newPassword: 'another long password 1' } }))
    expect(answers.map((r) => r.statusCode)).toEqual([400, 400, 400, 400, 400, 400])
    expect(new Set(answers.map((r) => r.json().code))).toEqual(new Set(['INVALID_PASSWORD'])) // locked looks the same
    expect((await signIn(victim)).res.statusCode).toBe(401) // and sign-in is now locked too
    await owner`delete from auth.login_failure where user_id = (select id from auth."user" where username = ${victim})`
  })
})

describe('decisions of 2 Dec 2026 and third review', () => {
  const failures = async (login: string) =>
    (await owner`select coalesce((select failed_count from auth.login_failure where user_id = (select id from auth."user" where username = ${login})), 0) as n`)[0]!.n as number

  it('staff numbers are unique per organization: two organizations can use the same one', async () => {
    const identity = app.identity!
    const deps = { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false }
    // cash-a1 exists in org A; org B may use the same staff number.
    const [u] = await owner`insert into users (organization_id, full_name) values (${ids.org_b!}, 'Same number in B') returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${ids.org_b!}, ${u!.id}, 'Cashier', ${ids.prem_b1!})`
    const created = await createStaffLogin(deps, { organizationId: ids.org_b!, userId: u!.id, staffNumber: 'cash-a1', name: 'B cashier', password: PW })
    expect(created.login).toBe(`b${run}.cash-a1`)
    expect(uname('cash_a1')).toBe(`a${run}.cash-a1`)
    expect((await signIn(created.login)).res.statusCode).toBe(200)
    expect((await signIn(uname('cash_a1'))).res.statusCode).toBe(200)

    // Within one organization the number stays unique.
    const [dup] = await owner`insert into users (organization_id, full_name) values (${ids.org_b!}, 'Duplicate in B') returning id`
    await expect(createStaffLogin(deps, { organizationId: ids.org_b!, userId: dup!.id, staffNumber: 'CASH-A1', name: 'Dup', password: PW })).rejects.toMatchObject({
      code: 'staff_number_taken',
    })
  })

  it('a rejected new password does not count towards the lockout; a correct change clears the counter', async () => {
    const victim = uname('cash_a2')
    await owner`delete from auth.login_failure where user_id = (select id from auth."user" where username = ${victim})`
    const { jar } = await signIn(victim)
    for (let i = 0; i < 6; i++) {
      const res = await call('POST', '/v1/auth/change-password', { jar, body: { currentPassword: PW, newPassword: 'short' } })
      expect(res.statusCode).toBe(400)
      expect(res.json().code).not.toBe('INVALID_PASSWORD')
    }
    expect(await failures(victim)).toBe(0)
    expect((await signIn(victim)).res.statusCode).toBe(200) // not locked

    await call('POST', '/v1/auth/change-password', { jar, body: { currentPassword: 'wrong once', newPassword: 'another long password 1' } })
    expect(await failures(victim)).toBe(1)
    const ok = await call('POST', '/v1/auth/change-password', { jar, body: { currentPassword: PW, newPassword: 'another long password 1' } })
    expect(ok.statusCode).toBe(200)
    expect(await failures(victim)).toBe(0)
    // put the fixture password back
    const { jar: j2 } = await signIn(victim, 'another long password 1')
    expect((await call('POST', '/v1/auth/change-password', { jar: j2, body: { currentPassword: 'another long password 1', newPassword: PW } })).statusCode).toBe(200)
  })
})

describe('fourth review of Step 1.2', () => {
  it('two logins created for the same staff number at the same moment: one wins, the other gets a 409', async () => {
    const identity = app.identity!
    const deps = { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false }
    const users = await Promise.all(
      [1, 2].map(async (i) => (await owner`insert into users (organization_id, full_name) values (${ids.org_a!}, ${'Race ' + i}) returning id`)[0]!.id as string),
    )
    const results = await Promise.allSettled(
      users.map((userId) => createStaffLogin(deps, { organizationId: ids.org_a!, userId, staffNumber: `race-${run}`, name: 'Race', password: PW })),
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(lost.reason).toMatchObject({ status: 409 })
    expect(['staff_number_taken', 'login_taken']).toContain(lost.reason.code)
    const [n] = await owner`select count(*)::int as n from auth."user" where username = ${`a${run}.race-${run}`}`
    expect(n!.n).toBe(1) // no orphan identity
  })
})

describe('Step 1.3 review run: the race path of two logins for one staff number', () => {
  it('when Better Auth\'s own "already taken" check fires, the loser still gets a clean 409', async () => {
    const identity = app.identity!
    const deps = { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false }
    // Force the race path: the identity exists in the auth tables, but our pre-check is bypassed by
    // making findAuthUser miss it once (as if the other request had not committed yet).
    const [u] = await owner`insert into users (organization_id, full_name) values (${ids.org_a!}, 'Race path') returning id`
    const login = `a${run}.racepath-${run}`
    const ctx = await identity.auth.$context
    await ctx.internalAdapter.createUser({ email: `${login}@staff.hola.invalid`, name: 'first', emailVerified: true, username: login } as never, { method: 'admin' })
    const original = identity.repo.findAuthUser
    identity.repo.findAuthUser = async () => null
    try {
      await expect(
        createStaffLogin(deps, { organizationId: ids.org_a!, userId: u!.id, staffNumber: `racepath-${run}`, name: 'second', password: PW }),
      ).rejects.toMatchObject({ status: 409, code: 'login_taken' })
    } finally {
      identity.repo.findAuthUser = original
    }
  })
})
