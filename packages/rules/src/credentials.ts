import type { CredentialDesignation, ProfessionalCredential } from '@hola/domain'
import { parseDay } from './dates.ts'
import { rolesAtPremises, type StaffAccess } from './identity.ts'

/**
 * Professional credentials (spec §3.3, AC-04; Phase 1 Step 1.5 PR B, decided 6 Dec 2026).
 * App role ≠ professional authority: restricted dispensing needs BOTH the Superintendent / PIC role at
 * the premises AND a valid Pharmacist credential there. Days are business days (YYYY-MM-DD,
 * Africa/Dar_es_Salaam).
 */
export type CredentialFacts = ProfessionalCredential & { userId: string; designation: CredentialDesignation }

const has = (s: StaffAccess, role: string) => s.assignments.some((a) => a.role === role)

/** Verified and not expired. A credential stops being valid at the start of its expiry day. */
export function credentialIsValid(c: Pick<CredentialFacts, 'status' | 'expiry'>, today: string): boolean {
  if (c.status !== 'Verified' || parseDay(c.expiry) === null) return false
  // parseDay accepts rolled-over dates (2026-02-30); require the day to round-trip.
  if (new Date(`${c.expiry}T00:00:00Z`).toISOString().slice(0, 10) !== c.expiry) return false
  return c.expiry > today
}

const validPharmacist = (userId: string, credentials: ReadonlyArray<CredentialFacts>, today: string, premisesId?: string) =>
  credentials.some(
    (c) => c.userId === userId && c.designation === 'Pharmacist' && credentialIsValid(c, today) && (premisesId === undefined || c.premisesId === premisesId),
  )

/**
 * Restricted dispensing (prescription approval, Phase 4): the Superintendent / PIC role at this premises
 * and a valid Pharmacist credential held at this premises. A Cashier, Owner or GM never qualifies by role.
 */
export function canApproveRestrictedDispensing(
  staff: StaffAccess,
  credentials: ReadonlyArray<CredentialFacts>,
  premisesId: string,
  today: string,
): boolean {
  return rolesAtPremises(staff, premisesId).includes('Superintendent / PIC') && validPharmacist(staff.userId, credentials, today, premisesId)
}

/** A Superintendent / PIC (at any premises) holding a valid Pharmacist credential: verifies others' credentials. */
export function isCredentialVerifier(staff: StaffAccess, credentials: ReadonlyArray<CredentialFacts>, today: string): boolean {
  return has(staff, 'Superintendent / PIC') && validPharmacist(staff.userId, credentials, today)
}

/**
 * Verifying a credential: a verifier, or the Owner while the organization has no verifier yet (the
 * first one). Never the holder.
 */
export function canVerifyCredential(
  actor: StaffAccess,
  actorCredentials: ReadonlyArray<CredentialFacts>,
  target: { holderUserId: string; organizationHasVerifier: boolean },
  today: string,
): boolean {
  if (actor.userId === target.holderUserId) return false
  if (isCredentialVerifier(actor, actorCredentials, today)) return true
  return has(actor, 'Owner') && !target.organizationHasVerifier
}

/** Suspending a credential (a safety action): an Owner or a verifier. */
export function canSuspendCredential(actor: StaffAccess, actorCredentials: ReadonlyArray<CredentialFacts>, today: string): boolean {
  return has(actor, 'Owner') || isCredentialVerifier(actor, actorCredentials, today)
}

const gmAt = (s: StaffAccess, premisesId: string) => s.assignments.some((a) => a.role === 'General Manager' && a.premisesId === premisesId)

/**
 * Seeing a credential and its evidence: the holder, an Owner, a General Manager of its premises, and any
 * Superintendent / PIC (who verifies). Not a System Administrator.
 */
export function canSeeCredential(actor: StaffAccess, c: Pick<CredentialFacts, 'userId' | 'premisesId'>): boolean {
  return actor.userId === c.userId || has(actor, 'Owner') || has(actor, 'Superintendent / PIC') || gmAt(actor, c.premisesId)
}

/**
 * Recording a credential, or editing its details (which sends it back to verification): the holder for
 * themselves, an Owner, or a General Manager of its premises.
 */
export function canRecordCredential(actor: StaffAccess, c: Pick<CredentialFacts, 'userId' | 'premisesId'>): boolean {
  return actor.userId === c.userId || has(actor, 'Owner') || gmAt(actor, c.premisesId)
}
