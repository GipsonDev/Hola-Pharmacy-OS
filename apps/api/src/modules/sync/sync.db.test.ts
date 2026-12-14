/**
 * Offline sync against a real Postgres (Phase 1 Step 1.3): a signed-in user AND an enrolled
 * terminal post events; the API runs as the non-superuser API role.
 * Covers AC-01, AC-02, AC-18, AC-23, the actor rule and the owner's conditions a–c, and (Step 2.4 PR B) each
 * line's product and batch re-checked at replay.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, ensureApiLoginRole, withTenant } from '@hola/db'
import { uuidv7 } from '@hola/domain'
import { buildApp } from '../../app.ts'
import { createStaffLogin } from '../identity/service.ts'
import { parseTerminalKeys } from '../terminals/tokens.ts'
import { syncCallerFromRequest } from './caller.ts'
import { postgresSyncStore } from './repository.ts'
import { EVENT_ID_REUSED, OCCURRED_BEFORE_ENROLMENT, OCCURRED_IN_FUTURE, OCCURRED_OUT_OF_ORDER, SEQUENCE_REUSED } from './service.ts'
import { client, PW, type Jar } from '../../test-support/http.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required for database tests')

const ORIGIN = 'http://localhost:5174'
const run = randomBytes(3).toString('hex')
const owner = createDb(url, { max: 1 }).client
const apiUrl = new URL(url)
apiUrl.username = 'hola_api_synctest'
apiUrl.password = 'hola_api_synctest_pw'
const KEYS = `k1:${randomBytes(32).toString('base64url')}`
const DAY = 86_400_000

let api: ReturnType<typeof createDb>['client']
let app: ReturnType<typeof buildApp>
const decided: string[] = []
const ids: Record<string, string> = {}

const appInstance = () =>
  buildApp({
    sync: { store: postgresSyncStore(api), authenticate: syncCallerFromRequest(api), requireTerminal: true, onDecide: (id) => decided.push(id) },
    identity: {
      sql: api,
      config: { secret: 'test-secret-test-secret-test-secret-0123456789', baseURL: 'http://localhost:3001', trustedOrigins: [ORIGIN], rateLimit: false, breachedPasswordCheck: false },
      audit: { record: () => {} },
    },
    terminals: { keys: parseTerminalKeys(KEYS) },
  })
const { call, session, enrolledTerminal } = client(() => app, ORIGIN)

const sale = (o: { terminalId: string; sequence: number; actor?: string | undefined; premisesId?: string | undefined; eventId?: string; occurredAt?: Date; productId?: string; batchId?: string }) => ({
  type: 'sale.committed',
  schemaVersion: 1,
  eventId: o.eventId ?? uuidv7(),
  terminalId: o.terminalId,
  sequence: o.sequence,
  premisesId: o.premisesId ?? ids.prem_a1,
  registerShiftId: 'shift-1',
  actorUserId: o.actor ?? ids.user_cash_a1,
  occurredAt: (o.occurredAt ?? new Date(Date.now() - 60_000)).toISOString(),
  lines: [{ productId: o.productId ?? ids.product!, batchId: o.batchId ?? ids.batch!, packCode: 'STRIP', packQuantity: 2, baseUnits: 20, unitPrice: 3000, ruleVersion: 1 }],
  discount: 0,
  discountReason: null,
  total: 6000,
  tenders: [{ method: 'Cash', amount: 6000, claimedReference: null }],
})
type Result = { eventId: string; outcome: { status: string; reasons?: string[]; exceptions?: string[] }; duplicate?: boolean }
const sync = async (jar: Jar, token: string, events: object[], on?: ReturnType<typeof buildApp>) => {
  const res = await call('POST', '/v1/sync/events', { jar, token, body: { events }, ...(on ? { on } : {}) })
  expect(res.statusCode).toBe(200)
  return (res.json() as { results: Result[] }).results
}

let cashier: Jar
let manager: Jar

/**
 * An Active product of organization A with Tablet and Strip (10) packs, an approved rule version 1 for retail
 * pharmacies in force from today (an approval never takes effect in the past), stocked at a1 and a2, and one batch. Made by the database owner (fictional
 * demo data); the catalogue's own tests cover how the API makes these.
 */
async function product(): Promise<{ product: string; batch: string }> {
  const org = ids.org_a!
  const pic = ids.user_pic_a1!
  const [p] = await owner`insert into master_products (organization_id, generic_name, base_unit, lifecycle, reviewed_by, reviewed_at, approved_by, approved_at)
    values (${org}, ${'Demo paracetamol 500 mg ' + randomBytes(2).toString('hex')}, 'tablet', 'Active', ${pic}, now(), ${pic}, now()) returning id`
  const code = randomBytes(3).toString('hex')
  await owner`insert into product_packs (organization_id, product_id, code, label, factor, internal_code)
    select ${org}, id, k.code, k.label, k.factor, 'P' || lpad(product_number::text, 6, '0') || '-' || k.code
    from master_products, (values ('TAB', 'Tablet', 1), ('STRIP', 'Strip', 10)) as k(code, label, factor) where id = ${p!.id}`
  const [v] = await owner`insert into regulatory_rule_versions (organization_id, product_id, permitted_categories, prescription_required,
      source_reference, source_authority, source_checked_on, effective_from, created_by)
    values (${org}, ${p!.id}, '{"Retail Pharmacy"}'::premises_category[], false, 'Fictional demo — pharmacist to confirm', 'Fictional authority (demo)',
      app_business_day(), app_business_day(), ${pic}) returning id`
  await owner`update regulatory_rule_versions set status = 'Pending review', submitted_by = ${pic} where id = ${v!.id}`
  await owner`update regulatory_rule_versions set status = 'Approved', approved_by = ${pic} where id = ${v!.id}`
  for (const prem of [ids.prem_a1!, ids.prem_a2!]) {
    await owner`insert into premises_assortments (organization_id, premises_id, product_id, created_by) values (${org}, ${prem}, ${p!.id}, ${ids.user_owner_a!})`
  }
  const [b] = await owner`insert into stock_batches (organization_id, product_id, batch_number, expiry) values (${org}, ${p!.id}, ${'SYNC-' + code}, '2028-06-30') returning id`
  return { product: p!.id as string, batch: b!.id as string }
}

beforeAll(async () => {
  await ensureApiLoginRole(owner, apiUrl.toString())
  api = createDb(apiUrl.toString(), { max: 6 }).client
  app = appInstance()
  await app.ready()

  for (const org of ['a', 'b']) {
    const [o] = await owner`insert into organizations (name, login_code) values (${'Sync ' + org}, ${'s' + org + run}) returning id`
    const [le] = await owner`insert into legal_entities (organization_id, legal_name) values (${o!.id}, 'LE') returning id`
    ids[`org_${org}`] = o!.id
    for (const p of org === 'a' ? ['a1', 'a2'] : ['b1']) {
      // Ready to sell (premises gate): licence verified and in date, PIC named, selling enabled.
      const [pr] = await owner`insert into premises (organization_id, legal_entity_id, code, name, category, licence_status, licence_number, licence_expiry, pic_assignment, selling_enabled)
        values (${o!.id}, ${le!.id}, ${p.toUpperCase() + run}, ${'Premises ' + p}, 'Retail Pharmacy', 'Verified', 'DEMO-LIC', '2030-12-31', 'Fictional PIC (demo)', true) returning id`
      ids[`prem_${p}`] = pr!.id
    }
  }
  const past = new Date(Date.now() - 30 * DAY)
  const people: Array<[string, 'a' | 'b', string, string | null]> = [
    ['owner_a', 'a', 'Owner', null],
    ['cash_a1', 'a', 'Cashier', 'a1'],
    ['pic_a1', 'a', 'Superintendent / PIC', 'a1'],
    ['inv_a1', 'a', 'Inventory Officer', 'a1'],
    ['cash_a2', 'a', 'Cashier', 'a2'],
    ['susp_before', 'a', 'Cashier', 'a1'],
    ['susp_after', 'a', 'Cashier', 'a1'],
    ['cash_b1', 'b', 'Cashier', 'b1'],
  ]
  for (const [k, org, role, prem] of people) {
    const [u] = await owner`insert into users (organization_id, full_name, created_at) values (${ids[`org_${org}`]!}, ${k}, ${past.toISOString()}::timestamptz) returning id`
    await owner`insert into role_assignments (organization_id, user_id, role, premises_id, effective_from)
      values (${ids[`org_${org}`]!}, ${u!.id}, ${role}, ${prem ? ids[`prem_${prem}`]! : null}, '2026-01-01')`
    ids[`user_${k}`] = u!.id
  }
  // The status history records the server time of creation (0007); backdate it for the fixtures.
  await owner`update user_status_changes set changed_at = ${past.toISOString()}::timestamptz where user_id in (select id from users where organization_id = ${ids.org_a!} or organization_id = ${ids.org_b!})`
  // A verified credential for the PIC at a1 (premises gate).
  // A Verified credential names its verifier and evidence (0012).
  const evidenceId = randomUUID()
  await owner`insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
    values (${evidenceId}, ${ids.org_a!}, 'Credential evidence', 'application/pdf', 10, ${'0'.repeat(64)}, ${ids.org_a! + '/' + evidenceId}, ${ids.user_pic_a1!})`
  await owner`insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, status, expiry, evidence_document_id, verified_by)
    values (${ids.org_a!}, ${ids.user_pic_a1!}, ${ids.prem_a1!}, 'Pharmacist', 'DEMO-0001', 'Fictional council (demo)', 'Verified', '2030-12-31', ${evidenceId}, ${ids.user_owner_a!})`
  // a1 names that PIC (Step 1.6: the gate needs the named PIC's own credential). Naming a PIC switches
  // selling off (0014), so switch it on again afterwards.
  await owner`update premises set pic_user_id = ${ids.user_pic_a1!} where id = ${ids.prem_a1!}`
  await owner`update premises set selling_enabled = true where id = ${ids.prem_a1!}`
  // Suspension history (written by the users trigger; backdated here for the test).
  await owner`insert into user_status_changes (organization_id, user_id, status, changed_at)
    values (${ids.org_a!}, ${ids.user_susp_before!}, 'Suspended', ${new Date(Date.now() - 2 * DAY).toISOString()}::timestamptz)`
  await owner`update users set status = 'Suspended' where id = ${ids.user_susp_after!}` // suspended now, after the sales below

  // What the sales sell (Step 2.4 PR B: replay re-checks each line). Fictional demo data.
  const stocked = await product()
  Object.assign(ids, { product: stocked.product, batch: stocked.batch })

  const identity = app.identity!
  for (const k of ['owner_a', 'cash_a1']) {
    const r = await createStaffLogin(
      { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: false },
      { organizationId: ids.org_a!, userId: ids[`user_${k}`]!, staffNumber: k.replace('_', '-'), name: k, password: PW },
    )
    ids[`login_${k}`] = r.login
  }
  manager = await session(ids.login_owner_a!, true)
  cashier = await session(ids.login_cash_a1!, false)
})

afterAll(async () => {
  await app?.close()
  await api?.end()
  await owner.end()
})

const fresh = () => enrolledTerminal(manager, ids.prem_a1!)

describe('who may sync', () => {
  it('needs both a signed-in user and an active terminal', async () => {
    const t = await fresh()
    expect((await call('POST', '/v1/sync/events', { jar: cashier, body: { events: [sale({ terminalId: t.terminalId, sequence: 1 })] } })).statusCode).toBe(401)
    expect((await call('POST', '/v1/sync/events', { token: t.token, body: { events: [sale({ terminalId: t.terminalId, sequence: 1 })] } })).statusCode).toBe(401)
  })
})

describe('AC-18 idempotent replay and condition a (claim first)', () => {
  it('the same event after an API restart returns the original outcome as a duplicate, one row', async () => {
    const t = await fresh()
    const event = sale({ terminalId: t.terminalId, sequence: 1 })
    const [first] = await sync(cashier, t.token, [event])
    expect(first!.outcome.status).toBe('accepted')

    const restarted = appInstance() // a new API process: nothing in memory
    await restarted.ready()
    const [again] = await sync(cashier, t.token, [event], restarted)
    await restarted.close()
    expect(again).toMatchObject({ duplicate: true, outcome: first!.outcome })
    const [n] = await owner`select count(*)::int as n from offline_sync_events where event_id = ${event.eventId}`
    expect(n!.n).toBe(1)
  })

  it('two identical posts at the same moment: checks run once, one is the duplicate', async () => {
    const t = await fresh()
    const event = sale({ terminalId: t.terminalId, sequence: 1 })
    const before = decided.filter((id) => id === event.eventId).length
    const [a, b] = await Promise.all([sync(cashier, t.token, [event]), sync(cashier, t.token, [event])])
    expect([a![0]!.duplicate, b![0]!.duplicate].sort()).toEqual([false, true])
    expect(a![0]!.outcome).toEqual(b![0]!.outcome)
    expect(decided.filter((id) => id === event.eventId).length - before).toBe(1)
  })
})

describe('condition b: a reused sequence number', () => {
  it('another event with the same terminal and sequence goes to review, never a 500', async () => {
    const t = await fresh()
    await sync(cashier, t.token, [sale({ terminalId: t.terminalId, sequence: 1 })])
    const [second] = await sync(cashier, t.token, [sale({ terminalId: t.terminalId, sequence: 1 })])
    expect(second!.outcome.status).toBe('review_required')
    expect(second!.outcome.reasons).toContain(SEQUENCE_REUSED)
  })
})

describe('condition c: payload and outcome are real jsonb; actor and synced-by are both stored', () => {
  it('can be queried as JSON', async () => {
    const t = await fresh()
    const event = sale({ terminalId: t.terminalId, sequence: 1, actor: ids.user_pic_a1 })
    await sync(cashier, t.token, [event])
    const [row] = await owner`
      select payload->>'type' as type, outcome->>'status' as status, jsonb_typeof(payload) as kind,
             actor_user_id, synced_by_user_id
      from offline_sync_events where event_id = ${event.eventId}`
    expect(row).toEqual({ type: 'sale.committed', status: 'accepted', kind: 'object', actor_user_id: ids.user_pic_a1, synced_by_user_id: ids.user_cash_a1 })
  })
})

describe('AC-02 / AC-01: the terminal decides where, not the payload', () => {
  it('rejects an event naming another premises or another terminal', async () => {
    const t = await fresh()
    const [otherPremises, otherTerminal] = await sync(cashier, t.token, [
      sale({ terminalId: t.terminalId, sequence: 1, premisesId: ids.prem_a2 }),
      sale({ terminalId: uuidv7(), sequence: 2 }),
    ])
    expect(otherPremises!.outcome).toMatchObject({ status: 'rejected' })
    expect(otherTerminal!.outcome).toMatchObject({ status: 'rejected' })
  })

  it('another organization cannot see our events', async () => {
    const t = await fresh()
    const event = sale({ terminalId: t.terminalId, sequence: 1 })
    await sync(cashier, t.token, [event])
    expect(await withTenant(api, ids.org_b!, (tx) => tx`select 1 from offline_sync_events where event_id = ${event.eventId}`)).toHaveLength(0)
  })
})

describe('the actor rule (decided 3 Dec 2026)', () => {
  it('rejects an actor from another organization; reviews an actor without a selling role at this premises', async () => {
    const t = await fresh()
    const [otherOrg, noSellingRole, otherPremises] = await sync(cashier, t.token, [
      sale({ terminalId: t.terminalId, sequence: 1, actor: ids.user_cash_b1 }),
      sale({ terminalId: t.terminalId, sequence: 2, actor: ids.user_inv_a1 }),
      sale({ terminalId: t.terminalId, sequence: 3, actor: ids.user_cash_a2 }),
    ])
    expect(otherOrg!.outcome.status).toBe('rejected')
    expect(noSellingRole!.outcome.status).toBe('review_required')
    expect(otherPremises!.outcome.status).toBe('review_required')
  })

  it('reviews a sale made while the actor was suspended; a later suspension has no effect', async () => {
    const t = await fresh()
    // These sales happened just after midnight today in Dar es Salaam: after susp_before's suspension two days
    // ago, before susp_after's (at setup), and once the product's rule version had taken effect (today). The
    // terminal must have been enrolled before that (test fixture).
    await owner`update terminals set enrolled_at = now() - interval '30 days' where id = ${t.terminalId}`
    const [{ day }] = (await owner`select app_business_day()::text as day`) as unknown as [{ day: string }]
    // ... and always before susp_after's recorded suspension, even if setup ran just after midnight (review L6).
    const [{ ms }] = (await owner`select (extract(epoch from max(changed_at)) * 1000)::bigint::text as ms from user_status_changes
      where user_id = ${ids.user_susp_after!} and status = 'Suspended'`) as unknown as [{ ms: string | null }]
    expect(ms).not.toBeNull() // the fixture records susp_after's suspension
    const earlyToday = new Date(Math.min(Date.parse(`${day}T00:01:00+03:00`), Number(ms) - 60_000))
    const [whileSuspended, beforeSuspension] = await sync(cashier, t.token, [
      sale({ terminalId: t.terminalId, sequence: 1, actor: ids.user_susp_before, occurredAt: earlyToday }),
      sale({ terminalId: t.terminalId, sequence: 2, actor: ids.user_susp_after, occurredAt: earlyToday }),
    ])
    expect(whileSuspended!.outcome.status).toBe('review_required')
    expect(beforeSuspension!.outcome.status).toBe('accepted')
  })
})

describe('AC-23: sequence gaps', () => {
  it('flags a gap instead of dropping the event', async () => {
    const t = await fresh()
    await sync(cashier, t.token, [sale({ terminalId: t.terminalId, sequence: 1 })])
    const [gap] = await sync(cashier, t.token, [sale({ terminalId: t.terminalId, sequence: 3 })])
    expect(gap!.outcome.status).toBe('accepted_with_exception')
  })
})

describe('decided outcomes never change', () => {
  it('the API role cannot rewrite a decided outcome', async () => {
    const t = await fresh()
    const event = sale({ terminalId: t.terminalId, sequence: 1 })
    await sync(cashier, t.token, [event])
    await expect(
      withTenant(api, ids.org_a!, (tx) => tx`update offline_sync_events set status = 'rejected', outcome = '{}'::jsonb where event_id = ${event.eventId}`),
    ).rejects.toThrow(/decided once/)
  })
})

describe('review of Step 1.3: what the server trusts from the event', () => {
  it('an event id reused by a DIFFERENT event is kept as a conflict and reviewed, never answered as a duplicate', async () => {
    const t = await fresh()
    const original = sale({ terminalId: t.terminalId, sequence: 1 })
    const [first] = await sync(cashier, t.token, [original])
    const impostor = { ...sale({ terminalId: t.terminalId, sequence: 2 }), eventId: original.eventId, total: 3000, lines: [{ ...original.lines[0]!, packQuantity: 1 }], tenders: [{ method: 'Cash', amount: 3000, claimedReference: null }] }
    const [clash] = await sync(cashier, t.token, [impostor])
    expect(clash).toMatchObject({ duplicate: false, outcome: { status: 'review_required', reasons: [EVENT_ID_REUSED] } })
    const [kept] = await owner`select count(*)::int as n from offline_sync_conflicts where event_id = ${original.eventId} and sequence = 2`
    expect(kept!.n).toBe(1)
    const [row] = await owner`select sequence, outcome->>'status' as status from offline_sync_events where event_id = ${original.eventId}`
    expect(row).toEqual({ sequence: '1', status: first!.outcome.status }) // the original is untouched
    // Retrying the same conflicting event: same answer, no second review item.
    const [retry] = await sync(cashier, t.token, [impostor])
    expect(retry).toMatchObject({ duplicate: false, outcome: { status: 'review_required', reasons: [EVENT_ID_REUSED] } })
    const [still] = await owner`select count(*)::int as n from offline_sync_conflicts where event_id = ${original.eventId}`
    expect(still!.n).toBe(1)
    // The same event again is still a true duplicate.
    expect((await sync(cashier, t.token, [original]))[0]).toMatchObject({ duplicate: true })
  })

  it('reviews a sale dated in the future', async () => {
    const t = await fresh()
    const [r] = await sync(cashier, t.token, [sale({ terminalId: t.terminalId, sequence: 1, occurredAt: new Date(Date.now() + 3_600_000) })])
    expect(r!.outcome).toMatchObject({ status: 'review_required' })
    expect(r!.outcome.reasons).toContain(OCCURRED_IN_FUTURE)
  })

  it('reviews a sale dated before the terminal was enrolled (backdating to dodge a suspension)', async () => {
    const t = await fresh()
    const [r] = await sync(cashier, t.token, [sale({ terminalId: t.terminalId, sequence: 1, occurredAt: new Date(Date.now() - DAY) })])
    expect(r!.outcome.reasons).toContain(OCCURRED_BEFORE_ENROLMENT)
  })

  it('reviews a sale whose time goes backwards against an earlier sequence', async () => {
    const t = await fresh()
    const [a] = await sync(cashier, t.token, [sale({ terminalId: t.terminalId, sequence: 1, occurredAt: new Date(Date.now() - 30_000) })])
    expect(a!.outcome.status).toBe('accepted')
    // A small step back (clock correction) is tolerated…
    const [small] = await sync(cashier, t.token, [sale({ terminalId: t.terminalId, sequence: 2, occurredAt: new Date(Date.now() - 120_000) })])
    expect(small!.outcome.status).toBe('accepted')
    // …but going back more than the 5-minute tolerance is reviewed.
    const [b] = await sync(cashier, t.token, [sale({ terminalId: t.terminalId, sequence: 3, occurredAt: new Date(Date.now() - 20 * 60_000) })])
    expect(b!.outcome.reasons).toContain(OCCURRED_OUT_OF_ORDER)
  })
})

describe('Step 2.4 PR B: each line\'s product and batch are re-checked at replay', () => {
  it('a product suspended while the counter was offline sends the sale to review, never rejected; the sale is kept', async () => {
    const t = await fresh()
    const own = await product()
    await owner`update master_products set lifecycle = 'Suspended', suspended_by = ${ids.user_pic_a1!}, suspended_at = now(), suspended_as = 'Pharmacist' where id = ${own.product}`
    const event = sale({ terminalId: t.terminalId, sequence: 1, productId: own.product, batchId: own.batch })
    const [r] = await sync(cashier, t.token, [event])
    expect(r!.outcome).toEqual({ status: 'review_required', reasons: ['Line 1: The product is Suspended in the catalogue now'] })
    const [stored] = await withTenant(api, ids.org_a!, (tx) => tx`select status from offline_sync_events where event_id = ${event.eventId}`)
    expect(stored!.status).toBe('review_required')
  })

  it('AC-07: a batch recalled since the sale sends it to review', async () => {
    const t = await fresh()
    const own = await product()
    await owner`update stock_batches set status = 'Recalled' where id = ${own.batch}`
    const [r] = await sync(cashier, t.token, [sale({ terminalId: t.terminalId, sequence: 1, productId: own.product, batchId: own.batch })])
    expect(r!.outcome).toEqual({ status: 'review_required', reasons: ['Line 1: The batch is Recalled now'] })
  })

  it('AC-01: another organization\'s product is unknown here, and the sale goes to review', async () => {
    const t = await fresh()
    const [other] = await owner`insert into master_products (organization_id, generic_name, base_unit) values (${ids.org_b!}, 'Demo other org product', 'tablet') returning id`
    const [r] = await sync(cashier, t.token, [sale({ terminalId: t.terminalId, sequence: 1, productId: other!.id })])
    expect(r!.outcome.status).toBe('review_required')
    expect(r!.outcome.reasons).toEqual(expect.arrayContaining(["Line 1: The product is not in this organization's catalogue", 'Line 1: The batch is of another product']))
  })
})
