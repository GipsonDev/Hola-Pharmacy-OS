import { describe, expect, it } from 'vitest'
import { businessDay, checkSaleActor, SELLING_ROLES, type ActorFacts } from './sync-actor.ts'

const at = new Date('2027-03-10T09:00:00Z') // 12:00 in Dar es Salaam
const facts = (over: Partial<ActorFacts> = {}): ActorFacts => ({
  inOrganization: true,
  statusAtOccurredAt: 'Active',
  assignments: [{ role: 'Cashier', premisesId: 'A', effectiveFrom: '2027-01-01', effectiveTo: null }],
  ...over,
})

describe('who may have made an offline sale (Step 1.3 actor rule)', () => {
  it('accepts an active cashier assigned to the terminal\'s premises at the time', () => {
    expect(checkSaleActor(facts(), 'A', at)).toEqual({ result: 'ok' })
  })

  it('rejects an actor who is not a user of the caller\'s organization', () => {
    expect(checkSaleActor(facts({ inOrganization: false }), 'A', at)).toMatchObject({ result: 'rejected' })
  })

  it('sends to review an actor not assigned to this premises with a selling role at the time', () => {
    expect(checkSaleActor(facts(), 'B', at)).toMatchObject({ result: 'review_required' })
    const manager = facts({ assignments: [{ role: 'General Manager', premisesId: 'A', effectiveFrom: '2027-01-01', effectiveTo: null }] })
    expect(checkSaleActor(manager, 'A', at)).toMatchObject({ result: 'review_required' })
    const owner = facts({ assignments: [{ role: 'Owner', premisesId: null, effectiveFrom: '2027-01-01', effectiveTo: null }] })
    expect(checkSaleActor(owner, 'A', at)).toMatchObject({ result: 'review_required' }) // Owner is not a selling role
  })

  it('counts Cashier, Superintendent / PIC and PharmTech as selling roles', () => {
    expect([...SELLING_ROLES].sort()).toEqual(['Cashier', 'PharmTech', 'Superintendent / PIC'])
    for (const role of SELLING_ROLES)
      expect(checkSaleActor(facts({ assignments: [{ role, premisesId: 'A', effectiveFrom: '2027-01-01', effectiveTo: null }] }), 'A', at)).toEqual({ result: 'ok' })
  })

  it('judges the assignment on the business day in Dar es Salaam, not UTC', () => {
    // 22:30 UTC on 9 March is 01:30 on 10 March in Dar es Salaam (UTC+3).
    const lateEvening = new Date('2027-03-09T22:30:00Z')
    expect(businessDay(lateEvening)).toBe('2027-03-10')
    const startsTenth = facts({ assignments: [{ role: 'Cashier', premisesId: 'A', effectiveFrom: '2027-03-10', effectiveTo: null }] })
    expect(checkSaleActor(startsTenth, 'A', lateEvening)).toEqual({ result: 'ok' })
    const endedNinth = facts({ assignments: [{ role: 'Cashier', premisesId: 'A', effectiveFrom: '2027-01-01', effectiveTo: '2027-03-09' }] })
    expect(checkSaleActor(endedNinth, 'A', lateEvening)).toMatchObject({ result: 'review_required' })
  })

  it('sends to review a sale made while the actor was suspended; a later suspension has no effect', () => {
    expect(checkSaleActor(facts({ statusAtOccurredAt: 'Suspended' }), 'A', at)).toMatchObject({ result: 'review_required' })
    // "Suspended after occurredAt" means the status AT occurredAt was still Active:
    expect(checkSaleActor(facts({ statusAtOccurredAt: 'Active' }), 'A', at)).toEqual({ result: 'ok' })
  })

  it('sends to review a sale by an actor who had no account yet at the time', () => {
    expect(checkSaleActor(facts({ statusAtOccurredAt: null }), 'A', at)).toMatchObject({ result: 'review_required' })
  })
})
