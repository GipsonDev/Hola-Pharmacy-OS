import { describe, expect, it } from 'vitest'
import { canApproveCount, canCountAt, countedQuantityProblem, countVariances } from './counts.ts'
import type { StaffAccess } from './identity.ts'

/**
 * Stock counts (spec §7.4; Phase 2 Step 2.5 PR B, decided 14 Dec 2026): a count sheet per location, counted blind;
 * each line's variance is the counted quantity minus the ledger balance when that line was counted; a second
 * person with an approver role at that premises approves it, never anyone who took part, the Owner included.
 */

const at = (role: string, premisesId: string | null, userId = 'u1'): StaffAccess => ({ userId, assignments: [{ role: role as never, premisesId }] })
const count = (over: Partial<{ openedBy: string; submittedBy: string | null; countedBy: string[] }> = {}) => ({
  openedBy: 'counter',
  submittedBy: 'counter',
  countedBy: ['counter'],
  ...over,
})

describe('canCountAt: who opens a sheet and counts', () => {
  it('an Inventory Officer, PharmTech, General Manager or Superintendent / PIC at that premises, or the Owner', () => {
    for (const role of ['Inventory Officer', 'PharmTech', 'General Manager', 'Superintendent / PIC']) {
      expect([role, canCountAt(at(role, 'p1'), 'p1')]).toEqual([role, true])
      expect([role, canCountAt(at(role, 'p2'), 'p1')]).toEqual([role, false])
    }
    expect(canCountAt(at('Owner', null), 'p1')).toBe(true)
    expect(canCountAt(at('Cashier', 'p1'), 'p1')).toBe(false)
  })
})

describe('canApproveCount: a second person with an approver role at that premises', () => {
  it('a General Manager or Superintendent / PIC there, or the Owner, who took no part in the count', () => {
    expect(canApproveCount(at('General Manager', 'p1', 'gm'), 'p1', count())).toBe(true)
    expect(canApproveCount(at('Superintendent / PIC', 'p1', 'pic'), 'p1', count())).toBe(true)
    expect(canApproveCount(at('Owner', null, 'owner'), 'p1', count())).toBe(true)
    // Not an approver, or an approver at another premises.
    expect(canApproveCount(at('Inventory Officer', 'p1', 'io'), 'p1', count())).toBe(false)
    expect(canApproveCount(at('General Manager', 'p2', 'gm'), 'p1', count())).toBe(false)
  })

  it('nobody approves a count they opened, submitted or counted a line of, the Owner included', () => {
    expect(canApproveCount(at('General Manager', 'p1', 'gm'), 'p1', count({ openedBy: 'gm' }))).toBe(false)
    expect(canApproveCount(at('General Manager', 'p1', 'gm'), 'p1', count({ submittedBy: 'gm' }))).toBe(false)
    expect(canApproveCount(at('Owner', null, 'owner'), 'p1', count({ countedBy: ['counter', 'owner'] }))).toBe(false)
  })
})

describe('counted quantities and variances', () => {
  it('a counted quantity is a whole number of base units, zero or more', () => {
    expect(countedQuantityProblem(0)).toBeNull()
    expect(countedQuantityProblem(120)).toBeNull()
    for (const q of [-1, 1.5, Number.NaN, 2 ** 31]) expect([q, countedQuantityProblem(q)]).toEqual([q, 'quantity_invalid'])
  })

  it('the variance of a line is counted minus the balance when it was counted; lines with none post nothing', () => {
    expect(
      countVariances([
        { batchId: 'a', countedQty: 18, balanceAtCount: 20 },
        { batchId: 'b', countedQty: 5, balanceAtCount: 5 },
        { batchId: 'c', countedQty: 7, balanceAtCount: 0 },
      ]),
    ).toEqual([
      { batchId: 'a', quantity: -2 },
      { batchId: 'c', quantity: 7 },
    ])
  })
})
