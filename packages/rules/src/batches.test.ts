import { describe, expect, it } from 'vitest'
import type { BatchStatus, ProfessionalCredential } from '@hola/domain'
import { batchMoveAllowed, batchNumberProblem, canChangeBatchStatus, canCreateBatch, locationBuckets } from './batches.ts'
import { canReleaseStock } from './posting.ts'
import type { StaffAccess } from './identity.ts'

/**
 * Batches (Phase 2 Step 2.5 PR A, decided 14 Dec 2026, provisional until the superintendent pharmacist signs off):
 * a batch's status is organization-wide. Anyone who may hold stock at a premises holding the batch may block it
 * (quarantine, suspend, damage); a recall is the Owner's or the Superintendent / PIC's; unblocking it needs the
 * Superintendent / PIC role AND their own valid Pharmacist credential at EVERY premises holding stock of it
 * (non-negotiable 6). To block stock at one premises only, move it to a quarantine location.
 */

const today = '2026-12-14'
const at = (role: string, premisesId: string | null, userId = 'u1'): StaffAccess => ({ userId, assignments: [{ role: role as never, premisesId }] })
const both = (a: StaffAccess, role: string, premisesId: string): StaffAccess => ({ userId: a.userId, assignments: [...a.assignments, { role: role as never, premisesId }] })
const held = (premises: string[], warehouse = false) => ({ premises, warehouse })
const cred = (premisesId: string, over: Partial<ProfessionalCredential> = {}): ProfessionalCredential => ({
  userId: 'u1',
  premisesId,
  designation: 'Pharmacist',
  status: 'Verified',
  expiry: '2030-12-31',
  ...over,
})

describe('batchMoveAllowed: the batch status moves (the database enforces the same)', () => {
  it('blocks from Available; unblocks from Quarantined or Suspended; Recalled and Damaged are final', () => {
    const allowed: Array<[BatchStatus, BatchStatus]> = [
      ['Available', 'Quarantined'],
      ['Available', 'Suspended'],
      ['Available', 'Recalled'],
      ['Available', 'Damaged'],
      ['Quarantined', 'Available'],
      ['Quarantined', 'Recalled'],
      ['Quarantined', 'Damaged'],
      ['Suspended', 'Available'],
      ['Suspended', 'Recalled'],
    ]
    const all: BatchStatus[] = ['Available', 'Quarantined', 'Suspended', 'Recalled', 'Damaged']
    for (const from of all)
      for (const to of all) {
        const expected = allowed.some(([f, t]) => f === from && t === to)
        expect([from, to, batchMoveAllowed(from, to)]).toEqual([from, to, expected])
      }
  })
})

describe('canChangeBatchStatus (decided 14 Dec 2026)', () => {
  it('quarantine, suspend or damage the whole batch: the Owner, or the Superintendent / PIC at a premises holding it (reviews of PR A)', () => {
    for (const to of ['Quarantined', 'Suspended', 'Damaged'] as const) {
      expect(canChangeBatchStatus(at('Superintendent / PIC', 'p1'), [], 'Available', to, held(['p1', 'p2']), today)).toBe(true)
      expect(canChangeBatchStatus(at('Owner', null), [], 'Available', to, held(['p2']), today)).toBe(true)
      // An Inventory Officer or General Manager moves stock to quarantine at their premises instead.
      expect(canChangeBatchStatus(at('Inventory Officer', 'p1'), [], 'Available', to, held(['p1']), today)).toBe(false)
      expect(canChangeBatchStatus(at('General Manager', 'p1'), [], 'Available', to, held(['p1']), today)).toBe(false)
      expect(canChangeBatchStatus(at('Superintendent / PIC', 'p3'), [], 'Available', to, held(['p1']), today)).toBe(false)
      expect(canChangeBatchStatus(at('Cashier', 'p1'), [], 'Available', to, held(['p1']), today)).toBe(false)
    }
  })

  it('a recall: the Owner, or the Superintendent / PIC at a premises holding the batch', () => {
    expect(canChangeBatchStatus(at('Owner', null), [], 'Available', 'Recalled', held(['p1']), today)).toBe(true)
    expect(canChangeBatchStatus(at('Superintendent / PIC', 'p1'), [], 'Available', 'Recalled', held(['p1']), today)).toBe(true)
    expect(canChangeBatchStatus(at('General Manager', 'p1'), [], 'Available', 'Recalled', held(['p1']), today)).toBe(false)
    expect(canChangeBatchStatus(at('Inventory Officer', 'p1'), [], 'Available', 'Recalled', held(['p1']), today)).toBe(false)
  })

  it('non-negotiable 6: release or un-suspend needs the PIC role AND a valid Pharmacist credential at every premises holding stock', () => {
    for (const from of ['Quarantined', 'Suspended'] as const) {
      expect(canChangeBatchStatus(at('Superintendent / PIC', 'p1'), [cred('p1')], from, 'Available', held(['p1']), today)).toBe(true)
      // Held at a second premises where they are not the pharmacist in charge: refused.
      expect(canChangeBatchStatus(at('Superintendent / PIC', 'p1'), [cred('p1')], from, 'Available', held(['p1', 'p2']), today)).toBe(false)
      const atBoth = both(at('Superintendent / PIC', 'p1'), 'Superintendent / PIC', 'p2')
      expect(canChangeBatchStatus(atBoth, [cred('p1'), cred('p2')], from, 'Available', held(['p1', 'p2']), today)).toBe(true)
      // The role without the credential, a credential elsewhere, an expired one, or the Owner or GM role: refused.
      expect(canChangeBatchStatus(at('Superintendent / PIC', 'p1'), [], from, 'Available', held(['p1']), today)).toBe(false)
      expect(canChangeBatchStatus(at('Superintendent / PIC', 'p1'), [cred('p2')], from, 'Available', held(['p1']), today)).toBe(false)
      expect(canChangeBatchStatus(at('Superintendent / PIC', 'p1'), [cred('p1', { expiry: '2026-12-14' })], from, 'Available', held(['p1']), today)).toBe(false)
      expect(canChangeBatchStatus(at('Owner', null), [cred('p1')], from, 'Available', held(['p1']), today)).toBe(false)
      expect(canChangeBatchStatus(at('General Manager', 'p1'), [cred('p1')], from, 'Available', held(['p1']), today)).toBe(false)
    }
  })

  it('a batch held only at a warehouse, or nowhere, is blocked or recalled by the Owner only (decided 14 Dec 2026)', () => {
    for (const h of [held([], true), held([])]) {
      expect(canChangeBatchStatus(at('Owner', null), [], 'Available', 'Recalled', h, today)).toBe(true)
      expect(canChangeBatchStatus(at('Superintendent / PIC', 'p1'), [], 'Available', 'Recalled', h, today)).toBe(false)
      expect(canChangeBatchStatus(at('Superintendent / PIC', 'p1'), [], 'Available', 'Quarantined', h, today)).toBe(false)
    }
  })

  it('a batch with stock at a warehouse is never unblocked (no pharmacist in charge there yet)', () => {
    const both12 = both(at('Superintendent / PIC', 'p1'), 'Superintendent / PIC', 'p2')
    expect(canChangeBatchStatus(both12, [cred('p1'), cred('p2')], 'Quarantined', 'Available', held(['p1'], true), today)).toBe(false)
    expect(canChangeBatchStatus(both12, [cred('p1'), cred('p2')], 'Quarantined', 'Available', held([], true), today)).toBe(false)
  })

  it('a batch no premises holds is released by a pharmacist in charge at any premises', () => {
    expect(canChangeBatchStatus(at('Superintendent / PIC', 'p1'), [cred('p1')], 'Quarantined', 'Available', held([]), today)).toBe(true)
    expect(canChangeBatchStatus(at('General Manager', 'p1'), [], 'Quarantined', 'Available', held([]), today)).toBe(false)
  })

  it('never a move the status table refuses', () => {
    expect(canChangeBatchStatus(at('Owner', null), [], 'Recalled', 'Available', held(['p1']), today)).toBe(false)
    expect(canChangeBatchStatus(at('Superintendent / PIC', 'p1'), [cred('p1')], 'Recalled', 'Available', held(['p1']), today)).toBe(false)
  })
})

describe('canReleaseStock: moving stock out of a quarantine location (decided 14 Dec 2026)', () => {
  it('only the Superintendent / PIC at that premises with their own valid Pharmacist credential recorded there', () => {
    expect(canReleaseStock(at('Superintendent / PIC', 'p1'), [cred('p1')], 'p1', today)).toBe(true)
    expect(canReleaseStock(at('Superintendent / PIC', 'p1'), [], 'p1', today)).toBe(false)
    expect(canReleaseStock(at('Owner', null), [cred('p1')], 'p1', today)).toBe(false)
    expect(canReleaseStock(at('General Manager', 'p1'), [cred('p1')], 'p1', today)).toBe(false)
    expect(canReleaseStock(at('Superintendent / PIC', 'p2'), [cred('p2')], 'p1', today)).toBe(false)
  })
})

describe('creating a batch', () => {
  it('an approver or Inventory Officer at any premises, or the Owner', () => {
    expect(canCreateBatch(at('Inventory Officer', 'p1'))).toBe(true)
    expect(canCreateBatch(at('Superintendent / PIC', 'p1'))).toBe(true)
    expect(canCreateBatch(at('Owner', null))).toBe(true)
    expect(canCreateBatch(at('Cashier', 'p1'))).toBe(false)
    expect(canCreateBatch(at('PharmTech', 'p1'))).toBe(false)
  })

  it('a batch number is 1 to 40 visible characters, kept as printed', () => {
    expect(batchNumberProblem('LOT-2026/04A')).toBeNull()
    expect(batchNumberProblem('')).toBe('batch_number_invalid')
    expect(batchNumberProblem('  ')).toBe('batch_number_invalid')
    expect(batchNumberProblem(' A1')).toBe('batch_number_invalid')
    expect(batchNumberProblem('x'.repeat(41))).toBe('batch_number_invalid')
  })
})

describe('locationBuckets (AC-07): every row adds up', () => {
  const batch = (status: BatchStatus = 'Available', expiry = '2028-06-30') => ({ status, expiry })
  const now = new Date('2026-12-14T09:00:00Z')
  it('stock in a quarantine location is quarantined whatever the batch status', () => {
    expect(locationBuckets({ onHand: 7, reserved: 0 }, batch(), { sellable: false }, now)).toEqual({ physical: 7, available: 0, reserved: 0, quarantined: 7, expired: 0 })
  })
  it('a blocked batch is quarantined everywhere; an expired one is expired; the rest available', () => {
    expect(locationBuckets({ onHand: 5, reserved: 0 }, batch('Recalled'), { sellable: true }, now)).toMatchObject({ quarantined: 5, available: 0 })
    expect(locationBuckets({ onHand: 5, reserved: 0 }, batch('Available', '2026-12-01'), { sellable: true }, now)).toMatchObject({ expired: 5, available: 0 })
    expect(locationBuckets({ onHand: 5, reserved: 2 }, batch(), { sellable: true }, now)).toEqual({ physical: 5, available: 3, reserved: 2, quarantined: 0, expired: 0 })
  })
  it('a negative balance shows as physical 0 in every bucket (it is an exception to resolve, not stock)', () => {
    const b = locationBuckets({ onHand: -3, reserved: 0 }, batch(), { sellable: true }, now)
    expect(b).toEqual({ physical: 0, available: 0, reserved: 0, quarantined: 0, expired: 0 })
  })
})
