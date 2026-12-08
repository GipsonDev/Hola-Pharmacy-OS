/**
 * The first-Owner command against a real Postgres: the database owner creates the organization, the
 * login goes through the API's identity module on the API's role, and the Owner then signs in exactly
 * like anyone else (password change first). It never adds a second Owner or takes over an organization.
 */
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, ensureApiLoginRole, withTenant } from '@hola/db'
import { buildApp } from '../../app.ts'
import { inMemorySyncStore } from '../sync/store.ts'
import { verifyAuditChain } from '../audit/service.ts'
import { client, PW, type Jar } from '../../test-support/http.ts'
import { createFirstOwner, SETUP_CORRELATION_ID, SetupError, type FirstOwnerDeps, type FirstOwnerInput } from './first-owner.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const ORIGIN = 'http://localhost:5173'
const run = randomBytes(3).toString('hex')
const owner = createDb(url, { max: 2 }).client
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_setuptest'
apiUrl.password = 'hola_api_setuptest_pw'
let api: ReturnType<typeof createDb>['client']
let app: ReturnType<typeof buildApp>
let deps: FirstOwnerDeps
const { call } = client(() => app, ORIGIN)

const input = (over: Partial<FirstOwnerInput> = {}): FirstOwnerInput => ({
  organizationName: `Setup ${run}`,
  loginCode: `s${run}`,
  fullName: 'First Owner',
  staffNumber: 'owner01',
  password: PW,
  operator: 'tester',
  ...over,
})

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
  const identity = app.identity!
  deps = { owner, identity: { auth: identity.auth, repo: identity.repo, audit: identity.audit }, breachedPasswordCheck: false }
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

const owners = (organizationId: string) =>
  withTenant(owner, organizationId, (t) => t`select user_id from role_assignments where organization_id = ${organizationId} and role = 'Owner'`)

describe('first Owner setup command', () => {
  let organizationId = ''

  it('creates the organization, the Owner and a login that must change its password first', async () => {
    const r = await createFirstOwner(deps, input())
    organizationId = r.organizationId
    expect(r).toMatchObject({ organizationCreated: true, login: `s${run}.owner01` })
    expect(await owners(organizationId)).toHaveLength(1)

    const jar: Jar = new Map()
    expect((await call('POST', '/v1/auth/sign-in/username', { jar, body: { username: r.login, password: PW } })).statusCode).toBe(200)
    const me = (await call('GET', '/v1/me', { jar })).json() as { roles: string[]; passwordChangeRequired: boolean; mfa: { required: boolean } }
    expect(me.roles).toEqual(['Owner'])
    expect(me.passwordChangeRequired).toBe(true)
    expect(me.mfa.required).toBe(true)

    // Every step is in the organization's audit chain, marked as the command's, and the chain verifies.
    const events = await withTenant(owner, organizationId, (t) => t`select action, correlation_id, reason from audit_events where organization_id = ${organizationId} order by chain_position`)
    expect(events.map((e) => e.action)).toEqual(['organization.created', 'user.created', 'role.assigned', 'user.login_created'])
    expect(events.every((e) => e.correlation_id === SETUP_CORRELATION_ID && String(e.reason).includes('tester'))).toBe(true)
    expect((await withTenant(owner, organizationId, (t) => verifyAuditChain(t, organizationId))).ok).toBe(true)
  })

  it('refuses a second run: after the first Owner, people are added on the People screens', async () => {
    await expect(createFirstOwner(deps, input({ fullName: 'Someone Else', staffNumber: 'owner02' }))).rejects.toThrow(/already has an Owner with a login/)
    await expect(createFirstOwner(deps, input())).rejects.toThrow(/already has an Owner with a login/)
    expect(await owners(organizationId)).toHaveLength(1)
  })

  it('refuses a login code another organization uses', async () => {
    await expect(createFirstOwner(deps, input({ organizationName: 'Another name' }))).rejects.toThrow(/already used by another organization/)
  })

  it('refuses a short password or a bad login code before writing anything', async () => {
    const code = `t${run}`
    await expect(createFirstOwner(deps, input({ loginCode: code, password: 'short' }))).rejects.toBeInstanceOf(SetupError)
    await expect(createFirstOwner(deps, input({ loginCode: 'Not-Valid!' }))).rejects.toThrow(/login code/)
    expect(await owner`select 1 from organizations where login_code = ${code}`).toHaveLength(0)
  })

  it('a run that stopped before the login completes on the next run, without a second Owner', async () => {
    const code = `r${run}`
    // The login step fails (here: the identity module cannot see the login code yet).
    const failing: FirstOwnerDeps = { ...deps, identity: { ...deps.identity, repo: { ...deps.identity.repo, organizationLoginCode: async () => null } } }
    await expect(createFirstOwner(failing, input({ organizationName: `Stopped ${run}`, loginCode: code }))).rejects.toThrow(/Run the command again/)

    const r = await createFirstOwner(deps, input({ organizationName: `Stopped ${run}`, loginCode: code }))
    expect(r).toMatchObject({ organizationCreated: false, login: `${code}.owner01` })
    expect(await owners(r.organizationId)).toHaveLength(1)
    // A different name is not the stopped run's Owner.
    await expect(createFirstOwner(deps, input({ organizationName: `Stopped ${run}`, loginCode: code, fullName: 'Other' }))).rejects.toThrow(SetupError)
  })

  it('never completes a stopped run once the organization is in use, even with no Owner login (security review)', async () => {
    const code = `u${run}`
    const failing: FirstOwnerDeps = { ...deps, identity: { ...deps.identity, repo: { ...deps.identity.repo, organizationLoginCode: async () => null } } }
    await expect(createFirstOwner(failing, input({ organizationName: `Used ${run}`, loginCode: code }))).rejects.toThrow(/Run the command again/)
    const [o] = await owner`select id from organizations where login_code = ${code}`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    await owner`insert into premises (organization_id, legal_entity_id, code, name, category) values (${o!.id}, ${le!.id}, ${'U' + run}, 'In use', 'Retail Pharmacy')`

    await expect(createFirstOwner(deps, input({ organizationName: `Used ${run}`, loginCode: code }))).rejects.toThrow(/nothing was changed/)
    expect(await owner`select 1 from users where organization_id = ${o!.id} and auth_user_id is not null`).toHaveLength(0)
  })
})
