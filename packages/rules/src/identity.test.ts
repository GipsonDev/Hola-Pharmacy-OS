import { describe, expect, it } from 'vitest'
import { canUnlockUser, requiresMfa, rolesAtPremises, type StaffAccess } from './identity.ts'

const staff = (userId: string, ...assignments: StaffAccess['assignments']): StaffAccess => ({ userId, assignments })
const owner = staff('owner', { role: 'Owner', premisesId: null })
const gmA = staff('gm-a', { role: 'General Manager', premisesId: 'A' })
const cashierA = staff('cash-a', { role: 'Cashier', premisesId: 'A' })
const cashierB = staff('cash-b', { role: 'Cashier', premisesId: 'B' })
const cashierAB = staff('cash-ab', { role: 'Cashier', premisesId: 'A' }, { role: 'Cashier', premisesId: 'B' })
const picA = staff('pic-a', { role: 'Superintendent / PIC', premisesId: 'A' })
const gmB = staff('gm-b', { role: 'General Manager', premisesId: 'B' })
const sysadmin = staff('sys', { role: 'System Administrator', premisesId: null })

describe('MFA required roles (ADR 0004)', () => {
  it('requires MFA for Owner, General Manager, System Administrator and Superintendent / PIC', () => {
    expect(requiresMfa(['Owner'])).toBe(true)
    expect(requiresMfa(['General Manager'])).toBe(true)
    expect(requiresMfa(['System Administrator'])).toBe(true)
    expect(requiresMfa(['Superintendent / PIC'])).toBe(true)
  })
  it('does not require it for cashiers and stock roles, unless they also hold a privileged role', () => {
    expect(requiresMfa(['Cashier', 'PharmTech', 'Inventory Officer'])).toBe(false)
    expect(requiresMfa(['Cashier', 'General Manager'])).toBe(true)
    expect(requiresMfa([])).toBe(false)
  })
})

describe('unlocking a locked account (ADR 0004 condition d)', () => {
  it('nobody unlocks themselves here: Owners use MFA recovery', () => {
    expect(canUnlockUser(owner, owner)).toBe(false)
    expect(canUnlockUser(gmA, gmA)).toBe(false)
  })
  it('an Owner is never unlocked by someone else', () => {
    expect(canUnlockUser(gmA, owner)).toBe(false)
    expect(canUnlockUser(staff('owner-2', { role: 'Owner', premisesId: null }), owner)).toBe(false)
  })
  it('an Owner can unlock any other user in the organization', () => {
    expect(canUnlockUser(owner, gmA)).toBe(true)
    expect(canUnlockUser(owner, cashierB)).toBe(true)
    expect(canUnlockUser(owner, sysadmin)).toBe(true)
  })
  it('only an Owner unlocks a Superintendent / PIC, even at the General Manager\'s own premises', () => {
    expect(canUnlockUser(gmA, picA)).toBe(false)
    expect(canUnlockUser(owner, picA)).toBe(true)
    expect(canUnlockUser(gmA, staff('cash-pic', { role: 'Cashier', premisesId: 'A' }, { role: 'Superintendent / PIC', premisesId: 'A' }))).toBe(false)
  })
  it('a General Manager unlocks staff whose every premises is one of theirs (AC-02 scoping)', () => {
    expect(canUnlockUser(gmA, cashierA)).toBe(true)
    expect(canUnlockUser(gmA, cashierB)).toBe(false)
    expect(canUnlockUser(gmA, cashierAB)).toBe(false)
  })
  it('a General Manager cannot unlock other managers or the System Administrator', () => {
    expect(canUnlockUser(gmA, gmB)).toBe(false)
    expect(canUnlockUser(gmA, staff('gm-a2', { role: 'General Manager', premisesId: 'A' }))).toBe(false)
    expect(canUnlockUser(gmA, sysadmin)).toBe(false)
  })
  it('fails closed for staff with no premises assignment and for every other role', () => {
    expect(canUnlockUser(gmA, staff('nobody', { role: 'Cashier', premisesId: null }))).toBe(false)
    expect(canUnlockUser(cashierA, staff('cash-a2', { role: 'Cashier', premisesId: 'A' }))).toBe(false)
    expect(canUnlockUser(picA, cashierA)).toBe(false)
    expect(canUnlockUser(sysadmin, cashierA)).toBe(false)
  })
})

describe('roles at a premises (AC-02)', () => {
  it('lists the roles a user may exercise at one premises', () => {
    expect(rolesAtPremises(owner, 'A')).toEqual(['Owner'])
    expect(rolesAtPremises(cashierAB, 'B')).toEqual(['Cashier'])
    expect(rolesAtPremises(cashierA, 'B')).toEqual([])
    expect(rolesAtPremises(sysadmin, 'A')).toEqual([])
  })
})

describe('managing POS terminals (ADR 0004 §2, AC-02)', () => {
  it('an Owner anywhere, a General Manager only at their premises, nobody else', async () => {
    const { canManageTerminals } = await import('./identity.ts')
    expect(canManageTerminals(owner, 'A')).toBe(true)
    expect(canManageTerminals(owner, 'B')).toBe(true)
    expect(canManageTerminals(gmA, 'A')).toBe(true)
    expect(canManageTerminals(gmA, 'B')).toBe(false)
    expect(canManageTerminals(cashierA, 'A')).toBe(false)
    expect(canManageTerminals(picA, 'A')).toBe(false)
    expect(canManageTerminals(sysadmin, 'A')).toBe(false)
  })
})
