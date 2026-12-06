import { describe, expect, it } from 'vitest'
import type { StaffAccess } from './identity.ts'
import {
  canCreatePremises,
  canEditPremises,
  canManageLocationsAt,
  canManageOrganizationStructure,
  canSeeOrganizationStructure,
  canViewPremises,
  locationMustBeNonSellable,
  locationSellableByDefault,
} from './organization.ts'

const staff = (userId: string, ...assignments: StaffAccess['assignments']): StaffAccess => ({ userId, assignments })
const owner = staff('owner', { role: 'Owner', premisesId: null })
const gmA = staff('gm-a', { role: 'General Manager', premisesId: 'A' })
const cashierA = staff('cash-a', { role: 'Cashier', premisesId: 'A' })
const picA = staff('pic-a', { role: 'Superintendent / PIC', premisesId: 'A' })
const sysadmin = staff('sys', { role: 'System Administrator', premisesId: null })

describe('organization structure (Step 1.4, AC-02)', () => {
  it('only an Owner creates or edits legal entities and warehouses, and creates premises', () => {
    expect(canManageOrganizationStructure(owner)).toBe(true)
    expect(canCreatePremises(owner)).toBe(true)
    for (const s of [gmA, cashierA, picA, sysadmin]) {
      expect(canManageOrganizationStructure(s)).toBe(false)
      expect(canCreatePremises(s)).toBe(false)
    }
  })

  it('an Owner and General Managers may see legal entities and warehouses; nobody else', () => {
    expect(canSeeOrganizationStructure(owner)).toBe(true)
    expect(canSeeOrganizationStructure(gmA)).toBe(true)
    expect(canSeeOrganizationStructure(cashierA)).toBe(false)
    expect(canSeeOrganizationStructure(sysadmin)).toBe(false)
  })

  it('premises are edited by an Owner, or a General Manager of that premises only', () => {
    expect(canEditPremises(owner, 'B')).toBe(true)
    expect(canEditPremises(gmA, 'A')).toBe(true)
    expect(canEditPremises(gmA, 'B')).toBe(false)
    expect(canEditPremises(cashierA, 'A')).toBe(false)
    expect(canEditPremises(picA, 'A')).toBe(false)
  })

  it('staff see only their assigned premises; the System Administrator sees no business data', () => {
    expect(canViewPremises(cashierA, 'A')).toBe(true)
    expect(canViewPremises(cashierA, 'B')).toBe(false)
    expect(canViewPremises(owner, 'B')).toBe(true)
    expect(canViewPremises(sysadmin, 'A')).toBe(false)
  })

  it('stock locations: Owner anywhere, a General Manager at their premises, warehouses Owner only', () => {
    expect(canManageLocationsAt(owner, { premisesId: 'A' })).toBe(true)
    expect(canManageLocationsAt(owner, { warehouseId: 'W' })).toBe(true)
    expect(canManageLocationsAt(gmA, { premisesId: 'A' })).toBe(true)
    expect(canManageLocationsAt(gmA, { premisesId: 'B' })).toBe(false)
    expect(canManageLocationsAt(gmA, { warehouseId: 'W' })).toBe(false)
    expect(canManageLocationsAt(cashierA, { premisesId: 'A' })).toBe(false)
  })
})

describe('a warehouse cannot be a selling premises (Step 1.4)', () => {
  it('every location in a warehouse, and quarantine or in-transit anywhere, is non-sellable', () => {
    expect(locationMustBeNonSellable({ warehouseId: 'W', kind: 'Store' })).toBe(true)
    expect(locationMustBeNonSellable({ premisesId: 'A', kind: 'Quarantine' })).toBe(true)
    expect(locationMustBeNonSellable({ premisesId: 'A', kind: 'In transit' })).toBe(true)
    expect(locationMustBeNonSellable({ premisesId: 'A', kind: 'Dispensary' })).toBe(false)
  })

  it('a receiving bay starts non-sellable but may be made sellable', () => {
    expect(locationSellableByDefault({ premisesId: 'A', kind: 'Receiving bay' })).toBe(false)
    expect(locationMustBeNonSellable({ premisesId: 'A', kind: 'Receiving bay' })).toBe(false)
    expect(locationSellableByDefault({ premisesId: 'A', kind: 'Dispensary' })).toBe(true)
    expect(locationSellableByDefault({ warehouseId: 'W', kind: 'Store' })).toBe(false)
  })
})
