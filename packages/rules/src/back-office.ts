import { canUsePremises, locksPremises } from './access.ts'
import { auditScope } from './audit.ts'
import type { StaffAccess } from './identity.ts'
import { canSeeOrganizationStructure } from './organization.ts'
import { canSeeStaff } from './people.ts'

/**
 * What the back-office shell offers (Phase 1 Step 1.8). The shell only hides what the API would
 * refuse: every screen's data is still checked by the API (CLAUDE.md non-negotiable 5).
 */

export type BackOfficeSection = 'home' | 'organization' | 'premises' | 'catalogue' | 'inventory' | 'people' | 'audit'

/**
 * The premises screens (details, activation, Compliance Register): an Owner, and a General Manager or
 * Superintendent / PIC for the premises they are assigned to. Counter roles work at the counter.
 */
export function canSeePremisesAdmin(s: StaffAccess): boolean {
  return s.assignments.some(
    (a) => a.role === 'Owner' || ((a.role === 'General Manager' || a.role === 'Superintendent / PIC') && a.premisesId !== null),
  )
}

/** Navigation entries, in display order. */
export function backOfficeSections(s: StaffAccess): BackOfficeSection[] {
  const sections: BackOfficeSection[] = ['home']
  if (canSeeOrganizationStructure(s)) sections.push('organization')
  if (canSeePremisesAdmin(s)) sections.push('premises')
  // Every staff member reads the catalogue (Step 2.1); the API decides who changes it.
  if (s.assignments.length) sections.push('catalogue')
  // Stock at a premises (Step 2.5 PR C1): staff assigned to one, and the Owner; the API checks each premises.
  if (s.assignments.some((a) => a.role === 'Owner' || (a.role !== 'System Administrator' && a.premisesId !== null))) sections.push('inventory')
  if (canSeeStaff(s)) sections.push('people')
  if (auditScope(s) !== null) sections.push('audit')
  return sections
}

/**
 * Which premises the selector offers.
 * - `any`: a role that is not locked to premises (an Owner) picks any premises of the organization.
 * - `assigned`: staff roles pick only among the premises they are assigned to; with one, the selector is fixed.
 * - `none`: no premises at all (a System Administrator, or staff with no assignment: fails closed).
 */
export type PremisesChoice = { kind: 'any' } | { kind: 'assigned'; premisesIds: string[] } | { kind: 'none' }

export function premisesChoice(s: StaffAccess): PremisesChoice {
  const usable = s.assignments.filter((a) => a.role !== 'System Administrator')
  if (usable.some((a) => !locksPremises(a.role))) return { kind: 'any' }
  const premisesIds = [...new Set(usable.flatMap((a) => (a.premisesId === null ? [] : [a.premisesId])))]
  return premisesIds.length ? { kind: 'assigned', premisesIds } : { kind: 'none' }
}

/**
 * Who may be named pharmacist-in-charge of a premises: an active user holding the Superintendent / PIC
 * role there today (mirrors the API's picCandidate; the API decides). `today` is the business day.
 */
export function picCandidates<U extends { status: string; assignments: ReadonlyArray<{ role: string; premisesId: string | null; effectiveFrom: string; effectiveTo: string | null }> }>(
  users: ReadonlyArray<U>,
  premisesId: string,
  today: string,
): U[] {
  return users.filter(
    (u) =>
      u.status === 'Active' &&
      u.assignments.some(
        (a) => a.role === 'Superintendent / PIC' && a.premisesId === premisesId && a.effectiveFrom <= today && (a.effectiveTo === null || a.effectiveTo >= today),
      ),
  )
}

/** Whether a premises remembered from an earlier visit may still be selected. */
export function canSelectPremises(s: StaffAccess, premisesId: string): boolean {
  const assigned = s.assignments.flatMap((a) => (a.premisesId === null ? [] : [a.premisesId]))
  return s.assignments.some((a) => canUsePremises(a.role, assigned, premisesId))
}
