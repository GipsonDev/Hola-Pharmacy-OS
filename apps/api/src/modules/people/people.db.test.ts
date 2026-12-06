/**
 * People against a real Postgres, API as the non-superuser role (Phase 1 Step 1.5, PR A).
 * Users, logins and role assignments: who may manage whom (decided 6 Dec 2026), immediate effect of
 * suspension and ended roles, no rewriting of role history, one active Owner always, audit on every change.
 */
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, ensureApiLoginRole, withTenant } from '@hola/db'
import { previousDay } from '@hola/rules'
import { buildApp } from '../../app.ts'
import { inMemorySyncStore } from '../sync/store.ts'
import { createStaffLogin } from '../identity/service.ts'
import { verifyAuditChain } from '../audit/service.ts'
import { client, PW, type Jar } from '../../test-support/http.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const ORIGIN = 'http://localhost:5173'
const run = randomBytes(3).toString('hex')
const owner = createDb(url, { max: 1 }).client
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_peopletest'
apiUrl.password = 'hola_api_peopletest_pw'
let api: ReturnType<typeof createDb>['client']
let app: ReturnType<typeof buildApp>
const ids: Record<string, string> = {}
const { call, session } = client(() => app, ORIGIN)
const jars: Record<string, Jar> = {}
let today = ''
/** Whichever of the two Owners still holds the Owner role after the race test (tests run in order). */
let survivingOwner: Jar = new Map()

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
  today = ((await owner`select app_business_day()::text as d`)[0]!.d as string)
  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name, login_code) values (${'People ' + org}, ${'p' + org + run}) returning id`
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
    ['owner_a2', 'a', 'Owner', null, true],
    ['gm_a1', 'a', 'General Manager', 'a1', true],
    ['cash_a1', 'a', 'Cashier', 'a1', false],
    ['cash_a2', 'a', 'Cashier', 'a2', false],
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
    ids[`login_${k}`] = r.login
    jars[k] = await session(r.login, mfa)
  }
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

const P = '/v1/people'
const PW2 = 'my own new passphrase 42'
type User = { id: string; status: string; login: string | null; assignments: Array<{ id: string; role: string; premisesId: string | null; effectiveFrom: string; effectiveTo: string | null }> }

/** Signs in a login a manager created and replaces the manager's password with the holder's own. */
async function firstSignIn(login: string): Promise<Jar> {
  const jar = await session(login, false)
  const res = await call('POST', '/v1/auth/change-password', { jar, body: { currentPassword: PW, newPassword: PW2 } })
  expect(res.statusCode).toBe(200)
  return jar
}

describe('creating staff', () => {
  it('an Owner creates a user with a role and a login; they can sign in and use only their premises', async () => {
    const res = await call('POST', `${P}/users`, {
      jar: jars.owner_a!,
      body: { fullName: 'New Cashier (demo)', email: 'new.cashier@example.test', staffNumber: 'new-cash', password: PW, role: 'Cashier', premisesId: ids.prem_a2 },
    })
    expect(res.statusCode).toBe(201)
    const u = res.json() as User
    expect(u).toMatchObject({ status: 'Active', login: `p${'a' + run}.new-cash`.toLowerCase(), assignments: [{ role: 'Cashier', premisesId: ids.prem_a2, effectiveFrom: today, effectiveTo: null }] })
    const jar = await firstSignIn(u.login!)
    expect((await call('GET', `/v1/me/premises/${ids.prem_a2}`, { jar })).statusCode).toBe(200)
    expect((await call('GET', `/v1/me/premises/${ids.prem_a1}`, { jar })).statusCode).toBe(403)
    // The staff email stays on the user, not on the login (login emails are unique across organizations).
    const [a] = await owner`select email from auth."user" where username = ${u.login!}`
    expect(a!.email).toMatch(/@staff\.hola\.invalid$/)
  })

  it('a login someone else created must have its password changed first; the change signs out other sessions', async () => {
    const made = (await call('POST', `${P}/users`, {
      jar: jars.owner_a!,
      body: { fullName: 'Must change (demo)', staffNumber: 'must-change', password: PW, role: 'Cashier', premisesId: ids.prem_a1 },
    })).json() as User
    const jar = await session(made.login!, false)
    const other = await session(made.login!, false) // e.g. whoever chose the password, signed in as them
    const blocked = await call('GET', `/v1/me/premises/${ids.prem_a1}`, { jar })
    expect(blocked.statusCode).toBe(403)
    expect(blocked.json()).toMatchObject({ error: { code: 'password_change_required' } })
    expect((await call('GET', '/v1/me', { jar })).json()).toMatchObject({ passwordChangeRequired: true })
    const same = await call('POST', '/v1/auth/change-password', { jar, body: { currentPassword: PW, newPassword: PW } })
    expect(same.statusCode).toBe(400)
    expect((await call('POST', '/v1/auth/change-password', { jar, body: { currentPassword: PW, newPassword: PW2 } })).statusCode).toBe(200)
    expect((await call('GET', `/v1/me/premises/${ids.prem_a1}`, { jar })).statusCode).toBe(200)
    expect((await call('GET', '/v1/me', { jar: other })).statusCode).toBe(401)
  })

  it('a bad staff number or password refuses before anything is written; a taken staff number too', async () => {
    const count = async () => Number((await owner`select count(*) from users where organization_id = ${ids.org_a!}`)[0]!.count)
    const before = await count()
    const base = { fullName: 'X', role: 'Cashier', premisesId: ids.prem_a1 }
    expect((await call('POST', `${P}/users`, { jar: jars.owner_a!, body: { ...base, staffNumber: 'bad number!', password: PW } })).json()).toMatchObject({ error: { code: 'invalid_staff_number' } })
    expect((await call('POST', `${P}/users`, { jar: jars.owner_a!, body: { ...base, staffNumber: 'short-pw', password: 'short' } })).json()).toMatchObject({ error: { code: 'password_too_short' } })
    expect((await call('POST', `${P}/users`, { jar: jars.owner_a!, body: { ...base, staffNumber: 'cash-a1', password: PW } })).json()).toMatchObject({ error: { code: 'staff_number_taken' } })
    expect(await count()).toBe(before)
  })

  it('a General Manager creates staff roles at their own premises only', async () => {
    const make = (role: string, premisesId: string | null, n: string) =>
      call('POST', `${P}/users`, { jar: jars.gm_a1!, body: { fullName: n, staffNumber: n, password: PW, role, premisesId } })
    expect((await make('PharmTech', ids.prem_a1!, 'gm-made-1')).statusCode).toBe(201)
    expect((await make('Cashier', ids.prem_a2!, 'gm-made-2')).statusCode).toBe(403)
    expect((await make('Superintendent / PIC', ids.prem_a1!, 'gm-made-3')).statusCode).toBe(403)
    expect((await make('General Manager', ids.prem_a1!, 'gm-made-4')).statusCode).toBe(403)
    expect((await make('Owner', null, 'gm-made-5')).statusCode).toBe(403)
  })

  it('a Cashier manages nobody; bodies with unknown fields are refused', async () => {
    expect((await call('GET', `${P}/users`, { jar: jars.cash_a1! })).statusCode).toBe(403)
    const res = await call('POST', `${P}/users`, {
      jar: jars.owner_a!,
      body: { fullName: 'X', staffNumber: 'x-org', password: PW, role: 'Cashier', premisesId: ids.prem_a1, organizationId: ids.org_b },
    })
    expect(res.statusCode).toBe(400)
  })
})

describe('AC-01 and AC-02: who sees whom', () => {
  it('another organization\'s users are invisible; a GM sees only staff at their premises', async () => {
    expect((await call('GET', `${P}/users/${ids.user_cash_a1}`, { jar: jars.owner_b! })).statusCode).toBe(404)
    expect((await call('POST', `${P}/users/${ids.user_cash_a1}/suspend`, { jar: jars.owner_b!, body: { reason: 'not mine' } })).statusCode).toBe(404)
    const list = (await call('GET', `${P}/users`, { jar: jars.gm_a1! })).json() as User[]
    expect(list.map((u) => u.id)).toContain(ids.user_cash_a1)
    expect(list.map((u) => u.id)).not.toContain(ids.user_cash_a2)
    expect((await call('GET', `${P}/users/${ids.user_cash_a2}`, { jar: jars.gm_a1! })).statusCode).toBe(404)
    expect((await call('POST', `${P}/users/${ids.user_cash_a2}/roles`, { jar: jars.gm_a1!, body: { role: 'Cashier', premisesId: ids.prem_a1 } })).statusCode).toBe(404)
  })

  it('a role cannot be given at another organization\'s premises', async () => {
    const res = await call('POST', `${P}/users/${ids.user_cash_a1}/roles`, { jar: jars.owner_a!, body: { role: 'PharmTech', premisesId: ids.prem_b1 } })
    expect(res.json()).toMatchObject({ error: { code: 'premises_not_found' } })
  })
})

describe('roles', () => {
  it('nobody changes their own roles or status; the message comes in Kiswahili too', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `${P}/users/${ids.user_owner_a}/suspend`,
      headers: { origin: ORIGIN, 'accept-language': 'sw', cookie: [...jars.owner_a!].map(([k, v]) => `${k}=${v}`).join('; ') },
      payload: { reason: 'testing myself' },
    })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toEqual({ error: { code: 'cannot_change_self', message: 'Huwezi kubadilisha majukumu au hali yako mwenyewe' } })
    expect((await call('POST', `${P}/users/${ids.user_gm_a1}/roles`, { jar: jars.gm_a1!, body: { role: 'Cashier', premisesId: ids.prem_a1 } })).statusCode).toBe(403)
  })

  it('a role never starts in the past, and the same role twice at a premises is refused', async () => {
    const back = await call('POST', `${P}/users/${ids.user_cash_a1}/roles`, { jar: jars.owner_a!, body: { role: 'PharmTech', premisesId: ids.prem_a1, effectiveFrom: previousDay(today) } })
    expect(back.json()).toMatchObject({ error: { code: 'role_starts_in_past' } })
    const dup = await call('POST', `${P}/users/${ids.user_cash_a1}/roles`, { jar: jars.owner_a!, body: { role: 'Cashier', premisesId: ids.prem_a1 } })
    expect(dup.json()).toMatchObject({ error: { code: 'role_already_assigned' } })
    const owner = await call('POST', `${P}/users/${ids.user_cash_a1}/roles`, { jar: jars.owner_a!, body: { role: 'Owner', premisesId: ids.prem_a1 } })
    expect(owner.json()).toMatchObject({ error: { code: 'role_premises_not_allowed' } })
  })

  it('a role ended today still applies today (the day being traded keeps its roles); it cannot reach back', async () => {
    const made = (await call('POST', `${P}/users`, {
      jar: jars.gm_a1!,
      body: { fullName: 'Short stay (demo)', staffNumber: 'short-stay', password: PW, role: 'Cashier', premisesId: ids.prem_a1 },
    })).json() as User
    const jar = await firstSignIn(made.login!)
    const aid = made.assignments[0]!.id
    const early = await call('POST', `${P}/role-assignments/${aid}/end`, { jar: jars.gm_a1!, body: { reason: 'left', lastDay: previousDay(today) } })
    expect(early.json()).toMatchObject({ error: { code: 'role_end_in_past' } })
    const ended = await call('POST', `${P}/role-assignments/${aid}/end`, { jar: jars.gm_a1!, body: { reason: 'left the branch' } })
    expect(ended.json()).toMatchObject({ effectiveTo: today })
    expect((await call('GET', `/v1/me/premises/${ids.prem_a1}`, { jar })).statusCode).toBe(200)
    // Once its last day has passed (here: set by the owner), the role is history: the user leaves the
    // GM's view, and even the Owner cannot change it.
    await owner`update role_assignments set effective_to = ${previousDay(today)}::date where id = ${aid}`
    expect((await call('GET', `/v1/me/premises/${ids.prem_a1}`, { jar })).statusCode).toBe(403)
    expect((await call('POST', `${P}/role-assignments/${aid}/end`, { jar: jars.gm_a1!, body: { reason: 'again' } })).statusCode).toBe(404)
    const again = await call('POST', `${P}/role-assignments/${aid}/end`, { jar: jars.owner_a!, body: { reason: 'again' } })
    expect(again.json()).toMatchObject({ error: { code: 'role_already_ended' } })
  })

  it('ending a role that has not started yet cancels it (it never applies)', async () => {
    const start = '2099-01-10'
    const made = await call('POST', `${P}/users/${ids.user_cash_a1}/roles`, { jar: jars.owner_a!, body: { role: 'PharmTech', premisesId: ids.prem_a1, effectiveFrom: start } })
    expect(made.statusCode).toBe(201)
    const ended = await call('POST', `${P}/role-assignments/${(made.json() as { id: string }).id}/end`, { jar: jars.owner_a!, body: { reason: 'plans changed' } })
    expect(ended.json()).toMatchObject({ effectiveFrom: start, effectiveTo: '2099-01-09' })
  })

  it('an Owner whose own role is ending cannot remove the only open-ended Owner', async () => {
    const roleOf = async (k: string) =>
      ((await call('GET', `${P}/users/${ids[`user_${k}`]}`, { jar: jars.owner_a! })).json() as User).assignments.find((a) => a.role === 'Owner')!.id
    const a2Role = await roleOf('owner_a2')
    await owner`update role_assignments set effective_to = ${today}::date + 30 where id = ${a2Role}`
    try {
      const res = await call('POST', `${P}/role-assignments/${await roleOf('owner_a')}/end`, { jar: jars.owner_a2!, body: { reason: 'leaving' } })
      expect(res.json()).toMatchObject({ error: { code: 'last_owner' } })
    } finally {
      await owner`update role_assignments set effective_to = null where id = ${a2Role}`
    }
  })

  it('two Owners ending each other at once leave one Owner', async () => {
    const ownerRole = async (k: string) =>
      ((await call('GET', `${P}/users/${ids[`user_${k}`]}`, { jar: jars.owner_a! })).json() as User).assignments.find((a) => a.role === 'Owner')!.id
    const aOwner = await ownerRole('owner_a')
    const a2Owner = await ownerRole('owner_a2')
    const [r1, r2] = await Promise.all([
      call('POST', `${P}/role-assignments/${a2Owner}/end`, { jar: jars.owner_a!, body: { reason: 'race' } }),
      call('POST', `${P}/role-assignments/${aOwner}/end`, { jar: jars.owner_a2!, body: { reason: 'race' } }),
    ])
    // One wins; the other is refused (the loser's role still applies today, so it is still an Owner).
    expect([r1, r2].filter((r) => r.statusCode === 200)).toHaveLength(1)
    expect([r1, r2].find((r) => r.statusCode !== 200)!.json()).toMatchObject({ error: { code: 'last_owner' } })
    const [left] = await owner`select count(*)::int as n from role_assignments ra join users u on u.id = ra.user_id
      where ra.organization_id = ${ids.org_a!} and ra.role = 'Owner' and ra.effective_to is null and u.status = 'Active'`
    expect(left!.n).toBe(1)
    survivingOwner = r1.statusCode === 200 ? jars.owner_a! : jars.owner_a2!
  })
})

describe('suspension', () => {
  it('a suspended user is signed out at once; reactivation lets them sign in again', async () => {
    const jar = await session(ids.login_cash_a2!, false)
    expect((await call('GET', '/v1/me', { jar })).statusCode).toBe(200)
    expect((await call('POST', `${P}/users/${ids.user_cash_a2}/suspend`, { jar: jars.owner_b!, body: { reason: 'not my staff' } })).statusCode).toBe(404)
    const s = await call('POST', `${P}/users/${ids.user_cash_a2}/suspend`, { jar: survivingOwner, body: { reason: 'investigation' } })
    expect(s.json()).toMatchObject({ status: 'Suspended' })
    expect((await call('GET', '/v1/me', { jar })).statusCode).toBe(401)
    expect((await call('POST', `${P}/users/${ids.user_cash_a2}/reactivate`, { jar: survivingOwner, body: { reason: 'cleared' } })).json()).toMatchObject({ status: 'Active' })
    expect((await call('GET', '/v1/me', { jar: await session(ids.login_cash_a2!, false) })).statusCode).toBe(200)
  })

  it('a suspension an Owner imposed is lifted only by an Owner; a GM lifts their own', async () => {
    const suspend = (jar: Jar) => call('POST', `${P}/users/${ids.user_cash_a1}/suspend`, { jar, body: { reason: 'till count missing' } })
    const lift = (jar: Jar) => call('POST', `${P}/users/${ids.user_cash_a1}/reactivate`, { jar, body: { reason: 'resolved' } })
    expect((await suspend(survivingOwner)).statusCode).toBe(200)
    expect((await lift(jars.gm_a1!)).json()).toMatchObject({ error: { code: 'suspended_by_owner' } })
    expect((await lift(survivingOwner)).json()).toMatchObject({ status: 'Active' })
    expect((await suspend(jars.gm_a1!)).statusCode).toBe(200)
    expect((await lift(jars.gm_a1!)).json()).toMatchObject({ status: 'Active' })
  })
})

describe('every change writes an audit record', () => {
  it('records creation, roles, status changes and logins, and the chain verifies', async () => {
    const actions = (await owner`select distinct action from audit_events where organization_id = ${ids.org_a!}`).map((r) => r.action as string)
    expect(actions).toEqual(expect.arrayContaining(['user.created', 'user.login_created', 'role.assigned', 'role.ended', 'user.suspended', 'user.reactivated']))
    expect(await withTenant(api, ids.org_a!, (tx) => verifyAuditChain(tx, ids.org_a!))).toMatchObject({ ok: true })
  })
})
