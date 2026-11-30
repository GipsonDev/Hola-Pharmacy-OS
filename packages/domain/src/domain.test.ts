import { describe, expect, it } from 'vitest'
import { tzs, lineTotal, uuidv7, UUID_PATTERN, saleCommittedV1 } from './index.ts'

describe('money', () => {
  it('rejects fractional shillings', () => {
    expect(() => tzs(10.5)).toThrow(RangeError)
  })
  it('multiplies by whole quantities only', () => {
    expect(lineTotal(tzs(3000), 3)).toBe(9000)
    expect(() => lineTotal(tzs(3000), 1.5)).toThrow(RangeError)
  })
})

describe('uuidv7', () => {
  it('produces valid, time-ordered ids', () => {
    const a = uuidv7(1_700_000_000_000)
    const b = uuidv7(1_700_000_000_001)
    expect(a).toMatch(UUID_PATTERN)
    expect(a[14]).toBe('7')
    expect(a < b).toBe(true)
  })
})

describe('sale.committed v1', () => {
  const valid = {
    type: 'sale.committed',
    schemaVersion: 1,
    eventId: uuidv7(),
    terminalId: 'MLG-T01',
    sequence: 1,
    premisesId: 'mlg',
    registerShiftId: 'shift-1',
    actorUserId: 'user-1',
    occurredAt: '2026-11-30T09:00:00Z',
    lines: [
      { productId: 'p1', batchId: 'b1', packCode: 'STRIP', packQuantity: 2, baseUnits: 20, unitPrice: 3000, ruleVersion: 1 },
    ],
    discount: 0,
    discountReason: null,
    total: 6000,
    tenders: [{ method: 'Cash', amount: 6000, claimedReference: null }],
  }
  it('accepts a well-formed event', () => {
    expect(saleCommittedV1.safeParse(valid).success).toBe(true)
  })
  it('rejects fractional money and empty sales', () => {
    expect(saleCommittedV1.safeParse({ ...valid, total: 6000.5 }).success).toBe(false)
    expect(saleCommittedV1.safeParse({ ...valid, lines: [] }).success).toBe(false)
  })
})
