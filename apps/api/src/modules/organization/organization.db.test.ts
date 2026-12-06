/**
 * Organization structure against a real Postgres, API as the non-superuser role (Phase 1 Step 1.4).
 * AC-01, AC-02, "a warehouse cannot be a selling premises", audit on every change, Kiswahili errors.
 */
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, ensureApiLoginRole, withTenant } from '@hola/db'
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
apiUrl.username = 'hola_api_orgapitest'
apiUrl.password = 'hola_api_orgapitest_pw'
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
    const [o] = await owner`insert into organizations (name, login_code) values (${'Org API ' + org}, ${'g' + org + run}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, ${'LE ' + org}) returning id`
    Object.assign(ids, { [`org_${org}`]: o!.id, [`le_${org}`]: le!.id })
    for (const p of org === 'a' ? ['a1', 'a2'] : ['b1']) {
      const [pr] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category)
        values (${o!.id}, ${le!.id}, ${p.toUpperCase() + run}, ${'Premises ' + p}, 'Retail Pharmacy') returning id`
      ids[`prem_${p}`] = pr!.id
    }
  }
  const people: Array<[string, 'a' | 'b', string, string | null, boolean]> = [
    ['owner_a', 'a', 'Owner', null, true],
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
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

const O = '/v1/organization'

describe('premises (spec §4.3)', () => {
  it('a new premises starts with selling disabled and licence evidence required; those fields cannot be sent', async () => {
    const body = { legalEntityId: ids.le_a, code: 'NEW' + run, name: 'New branch', category: 'ADDO' }
    const res = await call('POST', `${O}/premises`, { jar: jars.owner_a!, body })
    expect(res.statusCode).toBe(201)
    expect(res.json()).toMatchObject({ sellingEnabled: false, licenceStatus: 'Evidence required', category: 'ADDO' })
    for (const extra of [{ sellingEnabled: true }, { licenceStatus: 'Verified' }, { organizationId: ids.org_b }])
      expect((await call('POST', `${O}/premises`, { jar: jars.owner_a!, body: { ...body, code: 'X' + run, ...extra } })).statusCode).toBe(400)
    expect((await call('PATCH', `${O}/premises/${ids.prem_a1}`, { jar: jars.owner_a!, body: { sellingEnabled: true } })).statusCode).toBe(400)
  })

  it('a premises code is unique within the organization', async () => {
    const body = { legalEntityId: ids.le_a, code: 'DUP' + run, name: 'Dup', category: 'Retail Pharmacy' }
    expect((await call('POST', `${O}/premises`, { jar: jars.owner_a!, body })).statusCode).toBe(201)
    expect((await call('POST', `${O}/premises`, { jar: jars.owner_a!, body })).json()).toMatchObject({ error: { code: 'premises_code_taken' } })
  })
})

describe('AC-01: another organization is invisible', () => {
  it('its premises cannot be read or changed, and its legal entity cannot be used', async () => {
    expect((await call('GET', `${O}/premises/${ids.prem_a1}`, { jar: jars.owner_b! })).statusCode).toBe(404)
    expect((await call('PATCH', `${O}/premises/${ids.prem_a1}`, { jar: jars.owner_b!, body: { name: 'Taken over' } })).statusCode).toBe(404)
    const list = (await call('GET', `${O}/premises`, { jar: jars.owner_b! })).json() as Array<{ id: string }>
    expect(list.map((p) => p.id)).not.toContain(ids.prem_a1)
    const res = await call('POST', `${O}/premises`, { jar: jars.owner_b!, body: { legalEntityId: ids.le_a, code: 'XB' + run, name: 'X', category: 'ADDO' } })
    expect(res.json()).toMatchObject({ error: { code: 'legal_entity_not_found' } })
    const [name] = await owner`select name from premises where id = ${ids.prem_a1!}`
    expect(name!.name).toBe('Premises a1')
  })
})

describe('AC-02: staff see and change only their own premises', () => {
  it('a cashier sees only their premises and changes nothing', async () => {
    const list = (await call('GET', `${O}/premises`, { jar: jars.cash_a1! })).json() as Array<{ id: string }>
    expect(list.map((p) => p.id)).toEqual([ids.prem_a1])
    expect((await call('GET', `${O}/premises/${ids.prem_a2}`, { jar: jars.cash_a1! })).statusCode).toBe(403)
    expect((await call('PATCH', `${O}/premises/${ids.prem_a1}`, { jar: jars.cash_a1!, body: { name: 'Mine now' } })).statusCode).toBe(403)
  })

  it('a General Manager edits their premises only, cannot open or close a branch, and cannot create premises', async () => {
    const ok = await call('PATCH', `${O}/premises/${ids.prem_a1}`, { jar: jars.gm_a1!, body: { licenceNumber: 'DEMO-LIC-1', licenceExpiry: '2028-06-30' } })
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toMatchObject({ licenceNumber: 'DEMO-LIC-1', licenceExpiry: '2028-06-30', licenceStatus: 'Evidence required' })
    expect((await call('PATCH', `${O}/premises/${ids.prem_a2}`, { jar: jars.gm_a1!, body: { name: 'Not mine' } })).statusCode).toBe(403)
    expect((await call('PATCH', `${O}/premises/${ids.prem_a1}`, { jar: jars.gm_a1!, body: { status: 'Inactive' } })).statusCode).toBe(403)
    const create = await call('POST', `${O}/premises`, { jar: jars.gm_a1!, body: { legalEntityId: ids.le_a, code: 'GM' + run, name: 'GM', category: 'ADDO' } })
    expect(create.statusCode).toBe(403)
  })
})

describe('a warehouse cannot be a selling premises (Step 1.4)', () => {
  it('warehouse locations are non-sellable by default and cannot be made sellable; the error comes in Kiswahili too', async () => {
    const wh = await call('POST', `${O}/warehouses`, { jar: jars.owner_a!, body: { legalEntityId: ids.le_a, name: 'Central store' } })
    expect(wh.statusCode).toBe(201)
    const warehouseId = (wh.json() as { id: string }).id

    const loc = await call('POST', `${O}/locations`, { jar: jars.owner_a!, body: { warehouseId, name: 'Rack 1', kind: 'Store' } })
    expect(loc.json()).toMatchObject({ warehouseId, sellable: false })
    const sw = await app.inject({
      method: 'POST',
      url: `${O}/locations`,
      headers: { origin: ORIGIN, 'accept-language': 'sw-TZ,sw;q=0.9,en;q=0.5', cookie: [...jars.owner_a!].map(([k, v]) => `${k}=${v}`).join('; ') },
      payload: { warehouseId, name: 'Rack 2', kind: 'Store', sellable: true },
    })
    expect(sw.statusCode).toBe(400)
    expect(sw.json()).toEqual({ error: { code: 'location_must_be_non_sellable', message: 'Ghala, karantini au mzigo ulio njiani hauwezi kuuzwa' } })
    const locId = (loc.json() as { id: string }).id
    expect((await call('PATCH', `${O}/locations/${locId}`, { jar: jars.owner_a!, body: { sellable: true } })).json()).toMatchObject({
      error: { code: 'location_must_be_non_sellable', message: 'A warehouse, quarantine or in-transit location cannot sell' },
    })
    // A General Manager does not manage warehouse locations.
    expect((await call('POST', `${O}/locations`, { jar: jars.gm_a1!, body: { warehouseId, name: 'GM rack', kind: 'Store' } })).statusCode).toBe(403)
  })

  it('a premises location is sellable by default, a quarantine is not', async () => {
    const shelf = await call('POST', `${O}/locations`, { jar: jars.gm_a1!, body: { premisesId: ids.prem_a1, name: 'Shelf', kind: 'Dispensary' } })
    expect(shelf.json()).toMatchObject({ sellable: true })
    const q = await call('POST', `${O}/locations`, { jar: jars.gm_a1!, body: { premisesId: ids.prem_a1, name: 'Q', kind: 'Quarantine' } })
    expect(q.json()).toMatchObject({ sellable: false })
  })
})

describe('every change writes an audit record (hash-chained)', () => {
  it('records actor, action and entity for each change, and the chain verifies', async () => {
    const le = await call('POST', `${O}/legal-entities`, { jar: jars.owner_a!, body: { legalName: 'Audit Ltd (demo)' } })
    const leId = (le.json() as { id: string }).id
    await call('PATCH', `${O}/legal-entities/${leId}`, { jar: jars.owner_a!, body: { tin: '100-200-300' } })
    const events = await owner`select action, actor_user_id, actor_role::text as role, entity_id from audit_events
      where organization_id = ${ids.org_a!} and entity_id = ${leId} order by chain_position`
    expect(events).toEqual([
      { action: 'legal_entity.created', actor_user_id: ids.user_owner_a, role: 'Owner', entity_id: leId },
      { action: 'legal_entity.updated', actor_user_id: ids.user_owner_a, role: 'Owner', entity_id: leId },
    ])
    const result = await withTenant(api, ids.org_a!, (tx) => verifyAuditChain(tx, ids.org_a!))
    expect(result.ok).toBe(true)
  })

  it('a forged record breaks the chain', async () => {
    const [o] = await owner`insert into organizations (name) values ('Chain tamper test') returning id`
    const [u] = await owner`insert into users (organization_id, full_name) values (${o!.id}, 'Owner') returning id`
    await withTenant(api, o!.id, async (tx) => {
      const { appendAudit } = await import('../audit/service.ts')
      await appendAudit(tx, o!.id, { actorUserId: u!.id, actorRole: 'Owner', action: 'test.one', entityType: 't', entityId: '1' })
      await appendAudit(tx, o!.id, { actorUserId: u!.id, actorRole: 'Owner', action: 'test.two', entityType: 't', entityId: '2' })
    })
    expect((await withTenant(api, o!.id, (tx) => verifyAuditChain(tx, o!.id))).ok).toBe(true)
    // Someone with database access appends a record that is not chained properly.
    await owner`insert into audit_events (organization_id, chain_position, previous_hash, action, entity_type, entity_id, record_hash, actor_user_id)
      values (${o!.id}, 3, 'not-the-previous-hash', 'test.forged', 't', '3', 'made-up', ${u!.id})`
    expect(await withTenant(api, o!.id, (tx) => verifyAuditChain(tx, o!.id))).toEqual({ ok: false, brokenAt: 3 })
  })
})
