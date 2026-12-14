import { CREDENTIAL_DESIGNATIONS, type CredentialDesignation, type PremisesCategory, type ProfessionalCredential } from '@hola/domain'
import { isCalendarDay } from './dates.ts'
import { rolesAtPremises, type StaffAccess } from './identity.ts'

/**
 * Professional credentials (spec §3.3, AC-04; Phase 1 Step 1.5 PR B, decided 6 Dec 2026).
 * App role ≠ professional authority: restricted dispensing needs BOTH the Superintendent / PIC role at
 * the premises AND a valid Pharmacist credential there. Days are business days (YYYY-MM-DD,
 * Africa/Dar_es_Salaam).
 */
export type CredentialFacts = ProfessionalCredential

/**
 * The designations the named PIC must hold at a premises (decided 6 Dec 2026, pending the superintendent
 * pharmacist's confirmation): a Pharmacist for retail and wholesale; for an ADDO, an ADDO Dispenser or higher.
 * Mirrored by premises_required_designations() in migration 0014.
 */
export function requiredPicDesignations(category: PremisesCategory): ReadonlySet<CredentialDesignation> {
  return new Set(category === 'ADDO' ? CREDENTIAL_DESIGNATIONS : ['Pharmacist'])
}

const has = (s: StaffAccess, role: string) => s.assignments.some((a) => a.role === role)

/** Verified and not expired. A credential stops being valid at the start of its expiry day. */
export function credentialIsValid(c: Pick<CredentialFacts, 'status' | 'expiry'>, today: string): boolean {
  return c.status === 'Verified' && isCalendarDay(c.expiry) && c.expiry > today
}

/**
 * The pharmacist in charge at a premises: holds the Superintendent / PIC role THERE (the assignment itself, not
 * rolesAtPremises, which pairs every role with every assigned premises) AND their own valid, verified
 * Pharmacist credential recorded there (non-negotiable 6). Used for range authorization (AC-31), releasing stock
 * from quarantine and unblocking a batch (Step 2.5, decided 14 Dec 2026; provisional).
 */
export function pharmacistInChargeAt(staff: StaffAccess, credentials: ReadonlyArray<CredentialFacts>, premisesId: string, today: string): boolean {
  return (
    staff.assignments.some((a) => a.role === 'Superintendent / PIC' && a.premisesId === premisesId) &&
    credentials.some((c) => c.userId === staff.userId && c.premisesId === premisesId && c.designation === 'Pharmacist' && credentialIsValid(c, today))
  )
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
 * Seeing a credential and its evidence (ID and registration scans): the holder, an Owner, a General
 * Manager or Superintendent / PIC of its premises, and any verifier (who needs the whole organization's).
 * Not a System Administrator, nor a PIC elsewhere who cannot verify (security review of PR B).
 */
export function canSeeCredential(
  actor: StaffAccess,
  actorCredentials: ReadonlyArray<CredentialFacts>,
  c: Pick<CredentialFacts, 'userId' | 'premisesId'>,
  today: string,
): boolean {
  if (actor.userId === c.userId || has(actor, 'Owner') || gmAt(actor, c.premisesId)) return true
  if (actor.assignments.some((a) => a.role === 'Superintendent / PIC' && a.premisesId === c.premisesId)) return true
  return isCredentialVerifier(actor, actorCredentials, today)
}

/** Recording a credential: the holder for themselves, an Owner, or a General Manager of its premises. */
export function canRecordCredential(actor: StaffAccess, c: Pick<CredentialFacts, 'userId' | 'premisesId'>): boolean {
  return actor.userId === c.userId || has(actor, 'Owner') || gmAt(actor, c.premisesId)
}

/**
 * Editing a credential's details (which sends a Verified one back to verification). A Verified credential
 * only by its holder (e.g. a renewal): an Owner or GM editing it would remove someone's professional
 * authority without a suspension, and could leave the Owner verifying again (compliance review of PR B).
 * They may suspend it instead, which is audited as such. Pending ones: whoever may record them.
 */
export function canEditCredential(actor: StaffAccess, c: Pick<CredentialFacts, 'userId' | 'premisesId' | 'status'>): boolean {
  if (actor.userId === c.userId) return true
  return c.status !== 'Verified' && canRecordCredential(actor, c)
}
