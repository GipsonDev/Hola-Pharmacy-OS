/**
 * POS terminals against a real Postgres, API connected as a non-superuser role
 * (ADR 0004 §2, Step 1.2 PR C). The test plays the device with WebCrypto, as the PWA will.
 */
import { createHmac, randomBytes, webcrypto } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { LightMyRequestResponse } from 'fastify'
import { createDb, ensureApiLoginRole } from '@hola/db'
import { buildApp } from '../../app.ts'
import { inMemorySyncStore } from '../sync/store.ts'
import type { AuthAuditEvent } from '../identity/audit.ts'
import { createStaffLogin } from '../identity/service.ts'
import { parseTerminalKeys } from './tokens.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const ORIGIN = 'http://localhost:5174'
const PW = 'correct horse battery staple'
const run = randomBytes(3).toString('hex')
const owner = createDb(url, { max: 1 }).client
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_terminaltest'
apiUrl.password = 'hola_api_terminaltest_pw'
const key = () => randomBytes(32).toString('base64url')
const K_NEW = key()
const K_OLD = key()

let api: ReturnType<typeof createDb>['client']
let app: ReturnType<typeof buildApp>
const events: AuthAuditEvent[] = []
const ids: Record<string, string> = {}

const appWith = (keys: string) =>
  buildApp({
    sync: { store: inMemorySyncStore(), authenticate: async () => null },
    identity: {
      sql: api,
      config: { secret: 'test-secret-test-secret-test-secret-0123456789', baseURL: 'http://localhost:3001', trustedOrigins: [ORIGIN], rateLimit: false, breachedPasswordCheck: false },
      audit: { record: (e) => events.push(e) },
    },
    terminals: { keys: parseTerminalKeys(keys) },
  })

// ------------------------------------------------------------------ HTTP helpers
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
}
const call = async (
  method: 'GET' | 'POST',
  path: string,
  opts: { jar?: Jar; body?: object; token?: string; ip?: string; on?: ReturnType<typeof buildApp> } = {},
) => {
  const res = await (opts.on ?? app).inject({
    method,
    url: path,
    remoteAddress: opts.ip ?? `10.20.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
    headers: {
      origin: ORIGIN,
      ...(opts.jar?.size ? { cookie: [...opts.jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    ...(opts.body ? { payload: opts.body } : {}),
  })
  if (opts.jar) absorb(opts.jar, res)
  return res
}
function totp(base32: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const ch of base32.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0')
  const k = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)))
  const h = createHmac('sha1', k).update(counter).digest()
  const o = h[h.length - 1]! & 0xf
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}
const secrets = new Map<string, string>()
/** Signs in; MFA roles enrol TOTP the first time, then sign in with password + TOTP. */
async function session(login: string, mfa: boolean): Promise<Jar> {
  const jar: Jar = new Map()
  await call('POST', '/v1/auth/sign-in/username', { jar, body: { username: login, password: PW } })
  if (!mfa) return jar
  const known = secrets.get(login)
  if (known) {
    const done = await call('POST', '/v1/auth/two-factor/verify-totp', { jar, body: { code: totp(known) } })
    expect(done.statusCode).toBe(200)
    return jar
  }
  const enable = await call('POST', '/v1/auth/two-factor/enable', { jar, body: { password: PW } })
  const secret = new URL((enable.json() as { totpURI: string }).totpURI).searchParams.get('secret')!
  await call('POST', '/v1/auth/two-factor/verify-totp', { jar, body: { code: totp(secret) } })
  secrets.set(login, secret)
  return jar
}

// ------------------------------------------------------------------ the device
async function device() {
  const pair = (await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair
  const publicKey = await webcrypto.subtle.exportKey('jwk', pair.publicKey)
  const sign = async (message: string) =>
    Buffer.from(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(message))).toString('base64url')
  return { publicKey, sign }
}
async function tokenFor(terminalId: string, dev: Awaited<ReturnType<typeof device>>, on?: ReturnType<typeof buildApp>) {
  const ch = (await call('POST', '/v1/terminals/challenge', { body: { terminalId }, ...(on ? { on } : {}) })).json() as { challengeId: string; message: string }
  const res = await call('POST', '/v1/terminals/token', { body: { terminalId, challengeId: ch.challengeId, signature: await dev.sign(ch.message) }, ...(on ? { on } : {}) })
  return res
}

// ------------------------------------------------------------------ fixtures
beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = createDb(apiUrl.toString(), { max: 4 }).client
  app = appWith(`new:${K_NEW},old:${K_OLD}`)
  await app.ready()
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name, login_code) values (${'Terminals ' + org}, ${'t' + org + run}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    ids[`org_${org}`] = o!.id
    for (const p of org === 'a' ? ['a1', 'a2'] : ['b1']) {
      const [pr] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
        values (${o!.id}, ${le!.id}, ${p.toUpperCase() + run}, ${'Premises ' + p}, 'Retail Pharmacy') returning id`
      ids[`prem_${p}`] = pr!.id
    }
  }
  const people: Array<[string, 'a' | 'b', string, string | null]> = [
    ['owner_a', 'a', 'Owner', null],
    ['gm_a1', 'a', 'General Manager', 'a1'],
    ['cash_a1', 'a', 'Cashier', 'a1'],
    ['cash_a2', 'a', 'Cashier', 'a2'],
    ['owner_b', 'b', 'Owner', null],
  ]
  const identity = app.identity!
  for (const [k, org, role, prem] of people) {
    const [u] = await owner`insert into users (organization_id, full_name) values (${ids[`org_${org}`]!}, ${k}) returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id) values (${ids[`org_${org}`]!}, ${u!.id}, ${role}, ${prem ? ids[`prem_${prem}`]! : null})`
    ids[`user_${k}`] = u!.id
    const r = await createStaffLogin(
      { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false },
      { organizationId: ids[`org_${org}`]!, userId: u!.id, staffNumber: k.replace('_', '-'), name: k, password: PW },
    )
    ids[`login_${k}`] = r.login
  }
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

const register = (jar: Jar, premises: string, label = 'Counter 1') =>
  call('POST', '/v1/terminals', { jar, body: { premisesId: ids[`prem_${premises}`], registerCode: 'R1', label } })

async function enrolledTerminal(jar: Jar, premises = 'a1') {
  const reg = (await register(jar, premises)).json() as { terminalId: string; enrolmentCode: string }
  const dev = await device()
  const enrol = await call('POST', '/v1/terminals/enrol', { body: { code: reg.enrolmentCode, publicKey: dev.publicKey } })
  expect(enrol.statusCode).toBe(200)
  return { terminalId: reg.terminalId, dev, code: reg.enrolmentCode }
}

// ------------------------------------------------------------------ tests
describe('registering terminals (ADR 0004 §2, AC-02)', () => {
  it('an Owner, or a General Manager at that premises, gets a one-time enrolment code', async () => {
    const ownerJar = await session(ids.login_owner_a!, true)
    const res = await register(ownerJar, 'a2')
    expect(res.statusCode).toBe(201)
    expect(res.json()).toMatchObject({ terminalId: expect.any(String), enrolmentCode: expect.stringMatching(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/) })
    const [stored] = await owner`select code_hash from terminal_enrolment_codes where terminal_id = ${res.json().terminalId}`
    expect(stored!.code_hash).not.toContain(res.json().enrolmentCode.replace('-', '')) // only a hash is stored

    const gm = await session(ids.login_gm_a1!, true)
    expect((await register(gm, 'a1')).statusCode).toBe(201)
    expect((await register(gm, 'a2')).statusCode).toBe(403) // not their premises
    const cashier = await session(ids.login_cash_a1!, false)
    expect((await register(cashier, 'a1')).statusCode).toBe(403)
    const ownerB = await session(ids.login_owner_b!, true)
    expect((await register(ownerB, 'a1')).statusCode).toBe(404) // AC-01: another organization's premises is invisible
  })
})

describe('enrolment', () => {
  it('works once per code, accepts only a public P-256 key, and every failure looks the same', async () => {
    const ownerJar = await session(ids.login_owner_a!, true)
    const reg = (await register(ownerJar, 'a1')).json() as { terminalId: string; enrolmentCode: string }
    const dev = await device()

    const priv = (await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])) as CryptoKeyPair
    const privateJwk = await webcrypto.subtle.exportKey('jwk', priv.privateKey)
    expect((await call('POST', '/v1/terminals/enrol', { body: { code: reg.enrolmentCode, publicKey: privateJwk } })).json()).toMatchObject({ error: { code: 'invalid_public_key' } })
    expect((await call('POST', '/v1/terminals/enrol', { body: { code: reg.enrolmentCode, publicKey: { ...dev.publicKey, crv: 'P-384' } } })).statusCode).toBe(400)

    const ok = await call('POST', '/v1/terminals/enrol', { body: { code: reg.enrolmentCode.toLowerCase(), publicKey: dev.publicKey } })
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toMatchObject({ terminalId: reg.terminalId, premisesId: ids.prem_a1 })

    const again = await call('POST', '/v1/terminals/enrol', { body: { code: reg.enrolmentCode, publicKey: dev.publicKey } })
    const unknown = await call('POST', '/v1/terminals/enrol', { body: { code: 'ZZZZZ-ZZZZZ', publicKey: dev.publicKey } })
    expect(again.statusCode).toBe(400)
    expect(again.json()).toEqual(unknown.json())

    const late = (await register(ownerJar, 'a1')).json() as { enrolmentCode: string; terminalId: string }
    await owner`update terminal_enrolment_codes set expires_at = now() - interval '1 second' where terminal_id = ${late.terminalId}`
    expect((await call('POST', '/v1/terminals/enrol', { body: { code: late.enrolmentCode, publicKey: dev.publicKey } })).json()).toEqual(unknown.json())
  })
})

describe('terminal sign-in: challenge and token', () => {
  it('a correct signature over a fresh challenge gives a 15-minute token with a kid', async () => {
    const { terminalId, dev } = await enrolledTerminal(await session(ids.login_owner_a!, true))
    const res = await tokenFor(terminalId, dev)
    expect(res.statusCode).toBe(200)
    const { token, expiresAt } = res.json() as { token: string; expiresAt: string }
    const header = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString())
    expect(header).toMatchObject({ alg: 'HS256', kid: 'new' })
    expect(new Date(expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000 + 2000)
  })

  it('refuses a wrong signature, a reused challenge and an expired challenge', async () => {
    const { terminalId, dev } = await enrolledTerminal(await session(ids.login_owner_a!, true))
    const other = await device()
    const ch = (await call('POST', '/v1/terminals/challenge', { body: { terminalId } })).json() as { challengeId: string; message: string }
    expect((await call('POST', '/v1/terminals/token', { body: { terminalId, challengeId: ch.challengeId, signature: await other.sign(ch.message) } })).statusCode).toBe(401)
    // the challenge was used up by the failed attempt
    expect((await call('POST', '/v1/terminals/token', { body: { terminalId, challengeId: ch.challengeId, signature: await dev.sign(ch.message) } })).statusCode).toBe(401)

    const ch2 = (await call('POST', '/v1/terminals/challenge', { body: { terminalId } })).json() as { challengeId: string; message: string }
    await owner`update auth.terminal_challenge set expires_at = now() - interval '1 second' where id = ${ch2.challengeId}`
    expect((await call('POST', '/v1/terminals/token', { body: { terminalId, challengeId: ch2.challengeId, signature: await dev.sign(ch2.message) } })).statusCode).toBe(401)
  })
})

describe('the counter needs both the user and the terminal (AC-02)', () => {
  it('session + token: ok; either alone: refused; a user from another premises: refused', async () => {
    const { terminalId, dev } = await enrolledTerminal(await session(ids.login_owner_a!, true), 'a1')
    const { token } = (await tokenFor(terminalId, dev)).json() as { token: string }
    const cashierA1 = await session(ids.login_cash_a1!, false)

    const ok = await call('GET', '/v1/terminals/current', { jar: cashierA1, token })
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toMatchObject({ terminal: { id: terminalId, premisesId: ids.prem_a1 }, user: { id: ids.user_cash_a1 } })

    expect((await call('GET', '/v1/terminals/current', { jar: cashierA1 })).json()).toMatchObject({ error: { code: 'terminal_required' } })
    expect((await call('GET', '/v1/terminals/current', { token })).statusCode).toBe(401) // no user session
    const cashierA2 = await session(ids.login_cash_a2!, false)
    expect((await call('GET', '/v1/terminals/current', { jar: cashierA2, token })).json()).toMatchObject({ error: { code: 'premises_not_permitted' } })
    const ownerB = await session(ids.login_owner_b!, true)
    expect((await call('GET', '/v1/terminals/current', { jar: ownerB, token })).statusCode).toBe(401) // AC-01: another organization's terminal
  })
})

describe('revocation (ADR 0004 condition b)', () => {
  it('a revoked terminal\'s still-valid token is refused at once, and it gets no new one', async () => {
    const ownerJar = await session(ids.login_owner_a!, true)
    const { terminalId, dev } = await enrolledTerminal(ownerJar, 'a1')
    const { token } = (await tokenFor(terminalId, dev)).json() as { token: string }
    const cashier = await session(ids.login_cash_a1!, false)
    expect((await call('GET', '/v1/terminals/current', { jar: cashier, token })).statusCode).toBe(200)

    const gm = await session(ids.login_gm_a1!, true)
    expect((await call('POST', `/v1/terminals/${terminalId}/revoke`, { jar: gm, body: {} })).statusCode).toBe(400) // reason required
    const revoke = await call('POST', `/v1/terminals/${terminalId}/revoke`, { jar: gm, body: { reason: 'Device reported stolen' } })
    expect(revoke.statusCode).toBe(200)
    expect(events.find((e) => e.action === 'terminal.revoked')).toMatchObject({ actorUserId: ids.user_gm_a1, reason: 'Device reported stolen' })

    const after = await call('GET', '/v1/terminals/current', { jar: cashier, token }) // token not expired yet
    expect(after.statusCode).toBe(401)
    expect(after.json()).toMatchObject({ error: { code: 'terminal_revoked' } })
    expect((await call('POST', '/v1/terminals/challenge', { body: { terminalId } })).statusCode).toBe(401)
  })

  it('only an Owner, or a General Manager of that premises, may revoke; other organizations cannot see it', async () => {
    const ownerJar = await session(ids.login_owner_a!, true)
    const { terminalId } = await enrolledTerminal(ownerJar, 'a2')
    const gm = await session(ids.login_gm_a1!, true)
    expect((await call('POST', `/v1/terminals/${terminalId}/revoke`, { jar: gm, body: { reason: 'not mine' } })).statusCode).toBe(403)
    const cashier = await session(ids.login_cash_a2!, false)
    expect((await call('POST', `/v1/terminals/${terminalId}/revoke`, { jar: cashier, body: { reason: 'try' } })).statusCode).toBe(403)
    const ownerB = await session(ids.login_owner_b!, true)
    expect((await call('POST', `/v1/terminals/${terminalId}/revoke`, { jar: ownerB, body: { reason: 'try' } })).statusCode).toBe(404)
  })
})

describe('signing-key rotation (ADR 0004 condition c)', () => {
  it('tokens signed with an older key verify while it is listed, and fail once it is removed', async () => {
    const ownerJar = await session(ids.login_owner_a!, true)
    const { terminalId, dev } = await enrolledTerminal(ownerJar, 'a1')
    const cashier = await session(ids.login_cash_a1!, false)

    // An app whose signing key is still "old": its token carries kid "old".
    const oldApp = appWith(`old:${K_OLD}`)
    await oldApp.ready()
    const { token } = (await tokenFor(terminalId, dev, oldApp)).json() as { token: string }
    await oldApp.close()
    expect(JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString()).kid).toBe('old')

    expect((await call('GET', '/v1/terminals/current', { jar: cashier, token })).statusCode).toBe(200) // "new" first, "old" still listed

    const rotated = appWith(`new:${K_NEW}`) // old key removed
    await rotated.ready()
    const res = await call('GET', '/v1/terminals/current', { jar: cashier, token, on: rotated })
    expect(res.statusCode).toBe(401)
    await rotated.close()
  })

  it('refuses unknown kids and a forged signature', async () => {
    const ownerJar = await session(ids.login_owner_a!, true)
    const { terminalId, dev } = await enrolledTerminal(ownerJar, 'a1')
    const cashier = await session(ids.login_cash_a1!, false)
    const { token } = (await tokenFor(terminalId, dev)).json() as { token: string }
    const [h, p] = token.split('.')
    const forged = `${h}.${p}.${Buffer.from('x'.repeat(32)).toString('base64url')}`
    expect((await call('GET', '/v1/terminals/current', { jar: cashier, token: forged })).statusCode).toBe(401)
    const strangerApp = appWith(`other:${key()}`)
    await strangerApp.ready()
    expect((await call('GET', '/v1/terminals/current', { jar: cashier, token, on: strangerApp })).statusCode).toBe(401)
    await strangerApp.close()
  })

  it('rejects weak or malformed key configuration', () => {
    expect(() => parseTerminalKeys('')).toThrow(/at least one key/)
    expect(() => parseTerminalKeys(`k1:${Buffer.from('short').toString('base64url')}`)).toThrow(/32 random bytes/)
    expect(() => parseTerminalKeys(`k1:${K_NEW},k1:${K_OLD}`)).toThrow(/duplicate kid/)
  })
})
