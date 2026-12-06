import { describe, expect, it } from 'vitest'
import type { AppRole, ProfessionalCredential } from '@hola/domain'
import {
  canAttachLicenceEvidence,
  canManageObligations,
  canNamePic,
  canSuspendLicence,
  canSwitchSelling,
  canVerifyLicence,
  expiryReminders,
  obligationState,
} from './activation.ts'
import type { StaffAccess } from './identity.ts'

const TODAY = '2026-12-06'
const staff = (userId: string, ...a: Array<[AppRole, string | null]>): StaffAccess => ({
  userId,
  assignments: a.map(([role, premisesId]) => ({ role, premisesId })),
})
const pharmacist = (userId: string, premisesId = 'p1'): ProfessionalCredential => ({
  userId,
  premisesId,
  designation: 'Pharmacist',
  status: 'Verified',
  expiry: '2028-01-01',
})

describe('licence verification (AC-03, decided 6 Dec 2026)', () => {
  it('a credential verifier verifies a premises licence, never the premises\' own named PIC', () => {
    const pic2 = staff('pic2', ['Superintendent / PIC', 'p2'])
    expect(canVerifyLicence(pic2, [pharmacist('pic2', 'p2')], { picUserId: 'pic1' }, TODAY)).toBe(true)
    const pic1 = staff('pic1', ['Superintendent / PIC', 'p1'])
    expect(canVerifyLicence(pic1, [pharmacist('pic1')], { picUserId: 'pic1' }, TODAY)).toBe(false)
  })
  it('an Owner, GM or a PIC without a valid Pharmacist credential does not verify a licence', () => {
    expect(canVerifyLicence(staff('o', ['Owner', null]), [], { picUserId: 'pic1' }, TODAY)).toBe(false)
    expect(canVerifyLicence(staff('g', ['General Manager', 'p1']), [pharmacist('g')], { picUserId: 'pic1' }, TODAY)).toBe(false)
    expect(canVerifyLicence(staff('x', ['Superintendent / PIC', 'p2']), [{ ...pharmacist('x'), expiry: TODAY }], { picUserId: 'pic1' }, TODAY)).toBe(false)
  })
  it('an Owner or a verifier marks a licence expired or suspended', () => {
    expect(canSuspendLicence(staff('o', ['Owner', null]), [], TODAY)).toBe(true)
    expect(canSuspendLicence(staff('v', ['Superintendent / PIC', 'p2']), [pharmacist('v', 'p2')], TODAY)).toBe(true)
    expect(canSuspendLicence(staff('g', ['General Manager', 'p1']), [], TODAY)).toBe(false)
  })
})

describe('who does what at a premises', () => {
  const owner = staff('o', ['Owner', null])
  const gm = staff('g', ['General Manager', 'p1'])
  const gmElsewhere = staff('g2', ['General Manager', 'p2'])
  const pic = staff('pic', ['Superintendent / PIC', 'p1'])
  const cashier = staff('c', ['Cashier', 'p1'])
  it('selling is switched by an Owner or the premises\' GM only', () => {
    expect(canSwitchSelling(owner, 'p1')).toBe(true)
    expect(canSwitchSelling(gm, 'p1')).toBe(true)
    for (const s of [gmElsewhere, pic, cashier]) expect(canSwitchSelling(s, 'p1')).toBe(false)
  })
  it('licence evidence: Owner or the premises\' GM; naming the PIC: Owner', () => {
    expect(canAttachLicenceEvidence(gm, 'p1')).toBe(true)
    expect(canAttachLicenceEvidence(gmElsewhere, 'p1')).toBe(false)
    expect(canNamePic(owner)).toBe(true)
    expect(canNamePic(gm)).toBe(false)
  })
  it('the Compliance Register: Owner, and the premises\' GM and PIC', () => {
    for (const s of [owner, gm, pic]) expect(canManageObligations(s, 'p1')).toBe(true)
    for (const s of [gmElsewhere, cashier, staff('a', ['System Administrator', null])]) expect(canManageObligations(s, 'p1')).toBe(false)
  })
})

describe('Compliance Register', () => {
  it('an obligation is overdue after its due day and due soon within 30 days', () => {
    expect(obligationState({ status: 'Open', dueOn: '2026-12-05' }, TODAY)).toBe('Overdue')
    expect(obligationState({ status: 'Open', dueOn: TODAY }, TODAY)).toBe('Due soon')
    expect(obligationState({ status: 'Open', dueOn: '2027-01-05' }, TODAY)).toBe('Due soon')
    expect(obligationState({ status: 'Open', dueOn: '2027-01-06' }, TODAY)).toBe('Upcoming')
    expect(obligationState({ status: 'Done', dueOn: '2020-01-01' }, TODAY)).toBe('Done')
  })
  it('reminds of a verified licence and valid credentials at the premises expiring within 90 days, due the day before', () => {
    const premises = { id: 'p1', licenceStatus: 'Verified' as const, licenceExpiry: '2027-01-31' }
    const creds = [
      { ...pharmacist('a'), id: 'c1', expiry: '2027-02-15' },
      { ...pharmacist('b'), id: 'c2', expiry: '2028-01-01' }, // beyond 90 days
      { ...pharmacist('c'), id: 'c3', expiry: '2027-01-10', status: 'Suspended' as const }, // not valid
      { ...pharmacist('d', 'p2'), id: 'c4', expiry: '2027-01-10' }, // another premises
    ]
    expect(expiryReminders(premises, creds, TODAY)).toEqual([
      { kind: 'Licence renewal', dueOn: '2027-01-30', source: { type: 'licence', premisesId: 'p1' } },
      { kind: 'Credential renewal', dueOn: '2027-02-14', source: { type: 'credential', credentialId: 'c1', userId: 'a' } },
    ])
    expect(expiryReminders({ ...premises, licenceStatus: 'Pending verification' }, [], TODAY)).toEqual([])
  })
})
