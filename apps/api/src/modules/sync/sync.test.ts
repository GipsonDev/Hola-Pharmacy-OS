import { describe, expect, it } from 'vitest'
import { uuidv7, type Premises } from '@hola/domain'
import { buildApp } from '../../app.ts'
import { inMemorySyncStore } from './store.ts'
import type { Caller } from './routes.ts'

// Ids are UUIDs, as the server requires (Step 1.3); the tests' assertions are unchanged.
const MLG = '0190a000-0000-7000-8000-000000000001'
const U1 = '0190a000-0000-7000-8000-000000000002'
const T01 = '0190a000-0000-7000-8000-000000000003'

const premises: Premises = {
  id: MLG,
  organizationId: 'org',
  name: 'Malangali',
  code: 'MLG',
  category: 'Retail Pharmacy',
  status: 'Active',
  licenceStatus: 'Verified',
  licenceExpiry: '2030-01-01',
  picAssignment: 'Fictional PIC',
  picUserId: 'pic',
  sellingEnabled: true,
}

function setup(overrides: Partial<Premises> = {}, picRole: 'Superintendent / PIC' | 'Cashier' = 'Superintendent / PIC') {
  const caller: Caller = {
    organizationId: 'org',
    userId: U1,
    terminalId: T01,
    terminalPremisesId: MLG,
    terminalEnrolledAt: '2026-01-01T00:00:00.000Z',
    loadPremises: async () => ({ ...premises, ...overrides }),
    loadCredentials: async () => [{ userId: 'pic', premisesId: MLG, designation: 'Pharmacist', status: 'Verified', expiry: '2030-01-01' }],
    // The sale's actor is a Cashier; the named PIC ('pic') holds the PIC role unless a test says otherwise.
    loadActor: async (userId) => ({
      inOrganization: true,
      statusAtOccurredAt: 'Active',
      assignments: [{ role: userId === 'pic' ? picRole : 'Cashier', premisesId: MLG, effectiveFrom: '2026-01-01', effectiveTo: null }],
    }),
  }
  return buildApp({ sync: { store: inMemorySyncStore(), authenticate: async (h) => (h.authorization ? caller : null) } })
}

const sale = (sequence: number, eventId = uuidv7()) => ({
  type: 'sale.committed',
  schemaVersion: 1,
  eventId,
  terminalId: T01,
  sequence,
  premisesId: MLG,
  registerShiftId: 'shift-1',
  actorUserId: U1,
  occurredAt: '2026-11-30T09:00:00Z',
  lines: [{ productId: 'p1', batchId: 'b1', packCode: 'STRIP', packQuantity: 2, baseUnits: 20, unitPrice: 3000, ruleVersion: 1 }],
  discount: 0,
  discountReason: null,
  total: 6000,
  tenders: [{ method: 'Cash', amount: 6000, claimedReference: null }],
})

const post = (app: ReturnType<typeof setup>, events: unknown[], auth = true) =>
  app.inject({ method: 'POST', url: '/v1/sync/events', headers: auth ? { authorization: 'Bearer test' } : {}, payload: { events } })

describe('POST /v1/sync/events', () => {
  it('requires authentication', async () => {
    expect((await post(setup(), [sale(1)], false)).statusCode).toBe(401)
  })

  it('accepts a valid sale and returns the original outcome on replay (AC-18)', async () => {
    const app = setup()
    const event = sale(1)
    const first = (await post(app, [event])).json()
    const again = (await post(app, [event])).json()
    expect(first.results[0].outcome.status).toBe('accepted')
    expect(again.results[0].duplicate).toBe(true)
    expect(again.results[0].outcome).toEqual(first.results[0].outcome)
  })

  it('flags a sequence gap instead of dropping the event (AC-23)', async () => {
    const app = setup()
    await post(app, [sale(1)])
    const res = (await post(app, [sale(3)])).json()
    expect(res.results[0].outcome.status).toBe('accepted_with_exception')
  })

  it('sends sales from a premises that is not ready to human review', async () => {
    const res = (await post(setup({ licenceStatus: 'Pending verification' }), [sale(1)])).json()
    expect(res.results[0].outcome.status).toBe('review_required')
  })

  it('sends sales to review once the named PIC no longer holds the PIC role there (review of Step 1.6)', async () => {
    const res = (await post(setup({}, 'Cashier'), [sale(1)])).json()
    expect(res.results[0].outcome.status).toBe('review_required')
    expect(res.results[0].outcome.reasons.join()).toMatch(/pharmacist-in-charge/)
  })

  it('rejects malformed events and events from another terminal', async () => {
    const res = (await post(setup(), [{ type: 'sale.committed', total: 1.5 }, { ...sale(1), terminalId: 'OTHER' }])).json()
    expect(res.results.map((r: { outcome: { status: string } }) => r.outcome.status)).toEqual(['rejected', 'rejected'])
  })
})
