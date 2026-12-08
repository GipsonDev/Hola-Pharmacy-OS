import { describe, expect, it } from 'vitest'
import type { AppRole } from '@hola/domain'
import {
  canApproveRestrictedDispensing,
  canEditCredential,
  canRecordCredential,
  canSeeCredential,
  canSuspendCredential,
  canVerifyCredential,
  credentialIsValid,
  isCredentialVerifier,
  type CredentialFacts,
} from './credentials.ts'
import type { StaffAccess } from './identity.ts'

const TODAY = '2026-12-06'
const staff = (userId: string, ...a: Array<[AppRole, string | null]>): StaffAccess => ({
  userId,
  assignments: a.map(([role, premisesId]) => ({ role, premisesId })),
})
const cred = (userId: string, over: Partial<CredentialFacts> = {}): CredentialFacts => ({
  userId,
  premisesId: 'p1',
  designation: 'Pharmacist',
  status: 'Verified',
  expiry: '2028-01-01',
  ...over,
})

describe('credentialIsValid (AC-04)', () => {
  it('only a Verified credential that has not expired is valid', () => {
    expect(credentialIsValid(cred('u'), TODAY)).toBe(true)
    expect(credentialIsValid(cred('u', { status: 'Pending verification' }), TODAY)).toBe(false)
    expect(credentialIsValid(cred('u', { status: 'Suspended' }), TODAY)).toBe(false)
    expect(credentialIsValid(cred('u', { status: 'Expired' }), TODAY)).toBe(false)
  })
  it('expires at the start of its expiry day; invalid dates are never valid', () => {
    expect(credentialIsValid(cred('u', { expiry: '2026-12-07' }), TODAY)).toBe(true)
    expect(credentialIsValid(cred('u', { expiry: TODAY }), TODAY)).toBe(false)
    expect(credentialIsValid(cred('u', { expiry: '2026-02-30' }), TODAY)).toBe(false)
    expect(credentialIsValid(cred('u', { expiry: 'soon' }), TODAY)).toBe(false)
  })
})

describe('canApproveRestrictedDispensing (AC-04)', () => {
  const pic = staff('pic', ['Superintendent / PIC', 'p1'])
  it('a Superintendent / PIC with a valid Pharmacist credential at that premises may approve', () => {
    expect(canApproveRestrictedDispensing(pic, [cred('pic')], 'p1', TODAY)).toBe(true)
  })
  it('AC-04: a Cashier cannot approve, even holding a valid Pharmacist credential', () => {
    expect(canApproveRestrictedDispensing(staff('c', ['Cashier', 'p1']), [cred('c')], 'p1', TODAY)).toBe(false)
  })
  it('an Owner or General Manager cannot approve by role alone', () => {
    expect(canApproveRestrictedDispensing(staff('o', ['Owner', null]), [cred('o')], 'p1', TODAY)).toBe(false)
    expect(canApproveRestrictedDispensing(staff('g', ['General Manager', 'p1']), [cred('g')], 'p1', TODAY)).toBe(false)
  })
  it('an Owner who is also the PIC there with a valid Pharmacist credential may approve, and still never verifies their own', () => {
    const ownerPharmacist = staff('op', ['Owner', null], ['Superintendent / PIC', 'p1'])
    expect(canApproveRestrictedDispensing(ownerPharmacist, [cred('op')], 'p1', TODAY)).toBe(true)
    expect(canVerifyCredential(ownerPharmacist, [cred('op')], { holderUserId: 'op', organizationHasVerifier: false }, TODAY)).toBe(false)
  })
  it('AC-04: an expired, pending or suspended credential blocks approval', () => {
    for (const over of [{ expiry: TODAY }, { status: 'Pending verification' as const }, { status: 'Suspended' as const }])
      expect(canApproveRestrictedDispensing(pic, [cred('pic', over)], 'p1', TODAY)).toBe(false)
  })
  it('the credential must be a Pharmacist credential, held by the approver, at that premises', () => {
    expect(canApproveRestrictedDispensing(pic, [cred('pic', { designation: 'Pharmaceutical Technologist' })], 'p1', TODAY)).toBe(false)
    expect(canApproveRestrictedDispensing(pic, [cred('someone else')], 'p1', TODAY)).toBe(false)
    expect(canApproveRestrictedDispensing(pic, [cred('pic', { premisesId: 'p2' })], 'p1', TODAY)).toBe(false)
  })
  it('the PIC role must be at that premises', () => {
    expect(canApproveRestrictedDispensing(staff('pic', ['Superintendent / PIC', 'p2']), [cred('pic')], 'p1', TODAY)).toBe(false)
  })
})

describe('canVerifyCredential (decided 6 Dec 2026)', () => {
  const pic = staff('pic', ['Superintendent / PIC', 'p1'])
  const owner = staff('own', ['Owner', null])
  it('a Superintendent / PIC with a valid Pharmacist credential verifies others, never their own', () => {
    expect(isCredentialVerifier(pic, [cred('pic')], TODAY)).toBe(true)
    expect(canVerifyCredential(pic, [cred('pic')], { holderUserId: 'x', organizationHasVerifier: true }, TODAY)).toBe(true)
    expect(canVerifyCredential(pic, [cred('pic')], { holderUserId: 'pic', organizationHasVerifier: true }, TODAY)).toBe(false)
  })
  it('AC-04: a PIC whose own credential expired, or is not a Pharmacist credential, cannot verify', () => {
    expect(canVerifyCredential(pic, [cred('pic', { expiry: TODAY })], { holderUserId: 'x', organizationHasVerifier: false }, TODAY)).toBe(false)
    expect(canVerifyCredential(pic, [cred('pic', { designation: 'ADDO Dispenser' })], { holderUserId: 'x', organizationHasVerifier: false }, TODAY)).toBe(false)
  })
  it('the Owner verifies only while the organization has no verifier (the first credential), never their own', () => {
    expect(canVerifyCredential(owner, [], { holderUserId: 'x', organizationHasVerifier: false }, TODAY)).toBe(true)
    expect(canVerifyCredential(owner, [], { holderUserId: 'x', organizationHasVerifier: true }, TODAY)).toBe(false)
    expect(canVerifyCredential(owner, [], { holderUserId: 'own', organizationHasVerifier: false }, TODAY)).toBe(false)
  })
  it('nobody else verifies', () => {
    for (const s of [staff('g', ['General Manager', 'p1']), staff('c', ['Cashier', 'p1']), staff('a', ['System Administrator', null])])
      expect(canVerifyCredential(s, [cred(s.userId)], { holderUserId: 'x', organizationHasVerifier: false }, TODAY)).toBe(false)
  })
})

describe('seeing and suspending credentials', () => {
  const c = cred('holder', { premisesId: 'p1' })
  it('the holder, an Owner, a GM or PIC of the premises and any verifier see it; others do not', () => {
    const sees = (s: StaffAccess, mine: CredentialFacts[] = []) => canSeeCredential(s, mine, c, TODAY)
    expect(sees(staff('holder', ['Cashier', 'p1']))).toBe(true)
    expect(sees(staff('o', ['Owner', null]))).toBe(true)
    expect(sees(staff('g', ['General Manager', 'p1']))).toBe(true)
    expect(sees(staff('g2', ['General Manager', 'p2']))).toBe(false)
    expect(sees(staff('pic', ['Superintendent / PIC', 'p1']))).toBe(true)
    // A PIC elsewhere only as a verifier.
    expect(sees(staff('pic', ['Superintendent / PIC', 'p2']))).toBe(false)
    expect(sees(staff('pic', ['Superintendent / PIC', 'p2']), [cred('pic', { premisesId: 'p2' })])).toBe(true)
    expect(sees(staff('c', ['Cashier', 'p1']))).toBe(false)
    expect(sees(staff('a', ['System Administrator', null]))).toBe(false)
  })
  it('a Verified credential is edited only by its holder; an Owner or GM may edit it only while Pending', () => {
    const verified = cred('holder', { premisesId: 'p1' })
    const pending = cred('holder', { premisesId: 'p1', status: 'Pending verification' })
    expect(canEditCredential(staff('holder', ['Cashier', 'p1']), verified)).toBe(true)
    for (const s of [staff('o', ['Owner', null]), staff('g', ['General Manager', 'p1'])]) {
      expect(canEditCredential(s, verified)).toBe(false)
      expect(canEditCredential(s, pending)).toBe(true)
    }
    expect(canEditCredential(staff('g2', ['General Manager', 'p2']), pending)).toBe(false)
  })
  it('the holder, an Owner or a GM of the premises records a credential', () => {
    expect(canRecordCredential(staff('holder', ['Cashier', 'p1']), c)).toBe(true)
    expect(canRecordCredential(staff('o', ['Owner', null]), c)).toBe(true)
    expect(canRecordCredential(staff('g', ['General Manager', 'p1']), c)).toBe(true)
    expect(canRecordCredential(staff('g2', ['General Manager', 'p2']), c)).toBe(false)
    expect(canRecordCredential(staff('pic', ['Superintendent / PIC', 'p1']), c)).toBe(false)
  })
  it('an Owner or a verifier suspends; a GM or the holder does not', () => {
    expect(canSuspendCredential(staff('o', ['Owner', null]), [], TODAY)).toBe(true)
    expect(canSuspendCredential(staff('pic', ['Superintendent / PIC', 'p1']), [cred('pic')], TODAY)).toBe(true)
    expect(canSuspendCredential(staff('pic', ['Superintendent / PIC', 'p1']), [cred('pic', { status: 'Pending verification' })], TODAY)).toBe(false)
    expect(canSuspendCredential(staff('g', ['General Manager', 'p1']), [], TODAY)).toBe(false)
  })
})
