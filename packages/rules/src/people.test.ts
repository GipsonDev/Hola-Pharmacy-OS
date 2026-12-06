import { describe, expect, it } from 'vitest'
import type { StaffAccess } from './identity.ts'
import { canAssignRole, canLiftSuspension, canManageUser, canSeeStaff, canSeeUser, earliestLastDay, previousDay, roleAssignmentProblem } from './people.ts'

const staff = (userId: string, ...assignments: StaffAccess['assignments']): StaffAccess => ({ userId, assignments })
const owner = staff('owner', { role: 'Owner', premisesId: null })
const gmA = staff('gm-a', { role: 'General Manager', premisesId: 'A' })
const cashierA = staff('cash-a', { role: 'Cashier', premisesId: 'A' })
const cashierB = staff('cash-b', { role: 'Cashier', premisesId: 'B' })
const picA = staff('pic-a', { role: 'Superintendent / PIC', premisesId: 'A' })
const splitAB = staff('split', { role: 'Cashier', premisesId: 'A' }, { role: 'PharmTech', premisesId: 'B' })

describe('who manages staff (Step 1.5, decided 6 Dec 2026)', () => {
  it('Owners and General Managers see staff lists; a GM sees only staff at their premises', () => {
    expect(canSeeStaff(owner)).toBe(true)
    expect(canSeeStaff(gmA)).toBe(true)
    expect(canSeeStaff(cashierA)).toBe(false)
    expect(canSeeUser(gmA, cashierA)).toBe(true)
    expect(canSeeUser(gmA, cashierB)).toBe(false)
    expect(canSeeUser(owner, cashierB)).toBe(true)
  })

  it('an Owner assigns any role; a GM only staff roles at their own premises', () => {
    expect(canAssignRole(owner, { role: 'General Manager', premisesId: 'B' })).toBe(true)
    expect(canAssignRole(gmA, { role: 'Cashier', premisesId: 'A' })).toBe(true)
    expect(canAssignRole(gmA, { role: 'Inventory Officer', premisesId: 'A' })).toBe(true)
    expect(canAssignRole(gmA, { role: 'Cashier', premisesId: 'B' })).toBe(false)
    for (const role of ['Owner', 'General Manager', 'Superintendent / PIC', 'System Administrator'] as const)
      expect(canAssignRole(gmA, { role, premisesId: 'A' })).toBe(false)
    expect(canAssignRole(cashierA, { role: 'Cashier', premisesId: 'A' })).toBe(false)
  })

  it('nobody manages themselves; a GM manages only staff wholly within their premises and staff roles', () => {
    expect(canManageUser(owner, owner)).toBe(false)
    expect(canManageUser(owner, staff('owner-2', { role: 'Owner', premisesId: null }))).toBe(true)
    expect(canManageUser(gmA, cashierA)).toBe(true)
    expect(canManageUser(gmA, cashierB)).toBe(false)
    expect(canManageUser(gmA, splitAB)).toBe(false)
    expect(canManageUser(gmA, picA)).toBe(false)
    expect(canManageUser(gmA, staff('new'))).toBe(false)
    expect(canManageUser(gmA, gmA)).toBe(false)
  })

  it('a suspension an Owner imposed is lifted only by an Owner', () => {
    expect(canLiftSuspension(owner, 'Owner')).toBe(true)
    expect(canLiftSuspension(gmA, 'General Manager')).toBe(true)
    expect(canLiftSuspension(gmA, 'Owner')).toBe(false)
    expect(canLiftSuspension(gmA, null)).toBe(false)
    expect(canLiftSuspension(cashierA, 'General Manager')).toBe(false)
  })
})

describe('role assignment dates and premises', () => {
  const today = '2027-03-10'
  const ok = { role: 'Cashier' as const, premisesId: 'A', effectiveFrom: today, effectiveTo: null }

  it('premises-locked roles need a premises; Owner and System Administrator are organization-wide', () => {
    expect(roleAssignmentProblem(ok, today)).toBeNull()
    expect(roleAssignmentProblem({ ...ok, premisesId: null }, today)).toBe('role_premises_required')
    expect(roleAssignmentProblem({ ...ok, role: 'Owner' }, today)).toBe('role_premises_not_allowed')
    expect(roleAssignmentProblem({ ...ok, role: 'System Administrator', premisesId: null }, today)).toBeNull()
  })

  it('a role never starts in the past; it may end the day before it starts (never applies), not earlier', () => {
    expect(roleAssignmentProblem({ ...ok, effectiveFrom: '2027-03-09' }, today)).toBe('role_starts_in_past')
    expect(roleAssignmentProblem({ ...ok, effectiveFrom: '2027-04-01', effectiveTo: '2027-03-31' }, today)).toBeNull()
    expect(roleAssignmentProblem({ ...ok, effectiveFrom: '2027-04-01', effectiveTo: '2027-03-30' }, today)).toBe('role_ends_before_start')
  })

  it('a role ended today still applies today (the day being traded keeps its roles)', () => {
    expect(earliestLastDay(today)).toBe(today)
    expect(previousDay('2027-03-01')).toBe('2027-02-28')
    expect(previousDay('2028-01-01')).toBe('2027-12-31')
  })
})
