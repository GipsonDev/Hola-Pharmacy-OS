import type { Premises, ProfessionalCredential } from '@hola/domain'
import { credentialIsValid, isCredentialVerifier } from './credentials.ts'
import type { StaffAccess } from './identity.ts'
import { EXPIRY_WARNING_DAYS } from './stock.ts'

/**
 * Premises activation and the Compliance Register (spec §4.3, AC-03; Phase 1 Step 1.6, decided 6 Dec 2026).
 */
const has = (s: StaffAccess, role: string) => s.assignments.some((a) => a.role === role)
const roleAt = (s: StaffAccess, role: string, premisesId: string) => s.assignments.some((a) => a.role === role && a.premisesId === premisesId)

/**
 * Verifying a premises licence: a credential verifier (a Superintendent / PIC with a valid Pharmacist
 * credential), never the premises' own named PIC.
 */
export function canVerifyLicence(
  actor: StaffAccess,
  actorCredentials: ReadonlyArray<ProfessionalCredential>,
  premises: Pick<Premises, 'picUserId'>,
  today: string,
): boolean {
  return actor.userId !== premises.picUserId && isCredentialVerifier(actor, actorCredentials, today)
}

/** Marking a licence expired or suspended (a safety action, which switches selling off): an Owner or a verifier. */
export function canSuspendLicence(actor: StaffAccess, actorCredentials: ReadonlyArray<ProfessionalCredential>, today: string): boolean {
  return has(actor, 'Owner') || isCredentialVerifier(actor, actorCredentials, today)
}

/** Attaching licence evidence: an Owner or the premises' General Manager. */
export function canAttachLicenceEvidence(actor: StaffAccess, premisesId: string): boolean {
  return has(actor, 'Owner') || roleAt(actor, 'General Manager', premisesId)
}

/** Naming the PIC (the role is Owner-assigned, Step 1.5): an Owner. */
export function canNamePic(actor: StaffAccess): boolean {
  return has(actor, 'Owner')
}

/**
 * Switching selling on or off: an Owner or the premises' General Manager. On only when the premises is
 * ready (sellingBlockers), i.e. after a pharmacist verified the licence and the PIC's credential.
 */
export function canSwitchSelling(actor: StaffAccess, premisesId: string): boolean {
  return has(actor, 'Owner') || roleAt(actor, 'General Manager', premisesId)
}

/** Seeing and keeping a premises' Compliance Register: an Owner, or its General Manager or Superintendent / PIC. */
export function canManageObligations(actor: StaffAccess, premisesId: string): boolean {
  return has(actor, 'Owner') || roleAt(actor, 'General Manager', premisesId) || roleAt(actor, 'Superintendent / PIC', premisesId)
}

export type ObligationState = 'Done' | 'Overdue' | 'Due soon' | 'Upcoming'

/** Days between two YYYY-MM-DD days (b − a). */
function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)
}

/** Overdue once the due day has passed; due soon within 30 days. */
export function obligationState(o: { status: 'Open' | 'Done'; dueOn: string }, today: string): ObligationState {
  if (o.status === 'Done') return 'Done'
  const days = daysBetween(today, o.dueOn)
  if (days < 0) return 'Overdue'
  return days <= 30 ? 'Due soon' : 'Upcoming'
}

export type ExpiryReminder = {
  kind: 'Licence renewal' | 'Credential renewal'
  /** The renewal is due by the day before expiry: on the expiry day it no longer counts. */
  dueOn: string
  source: { type: 'licence'; premisesId: string } | { type: 'credential'; credentialId: string; userId: string }
}

/**
 * Automatic reminders for the Compliance Register (decision 4a): the licence and each valid credential at the
 * premises that expire within `horizonDays` (or already have, for the licence).
 */
export function expiryReminders(
  premises: Pick<Premises, 'id' | 'licenceStatus' | 'licenceExpiry'>,
  credentials: ReadonlyArray<ProfessionalCredential & { id: string }>,
  today: string,
  horizonDays = EXPIRY_WARNING_DAYS,
): ExpiryReminder[] {
  const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  const out: ExpiryReminder[] = []
  if (premises.licenceStatus === 'Verified' && premises.licenceExpiry && daysBetween(today, premises.licenceExpiry) <= horizonDays)
    out.push({ kind: 'Licence renewal', dueOn: dayBefore(premises.licenceExpiry), source: { type: 'licence', premisesId: premises.id } })
  for (const c of credentials)
    if (c.premisesId === premises.id && credentialIsValid(c, today) && daysBetween(today, c.expiry) <= horizonDays)
      out.push({ kind: 'Credential renewal', dueOn: dayBefore(c.expiry), source: { type: 'credential', credentialId: c.id, userId: c.userId } })
  return out.sort((a, b) => a.dueOn.localeCompare(b.dueOn))
}
