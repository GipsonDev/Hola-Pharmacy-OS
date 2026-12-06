import type { AppRole } from '@hola/domain'
import { locksPremises } from './access.ts'
import type { StaffAccess } from './identity.ts'

/**
 * Who may manage staff and their roles (spec §5, Phase 1 Step 1.5; decided 6 Dec 2026):
 * the Owner manages everyone; a General Manager manages staff at their own premises, in roles that
 * are not a manager, Superintendent / PIC or System Administrator role (the same boundary as unlocking).
 * Nobody changes their own roles or status.
 */

/** Only an Owner may assign these, or manage a user who holds one. */
const OWNER_ASSIGNED_ROLES: ReadonlySet<AppRole> = new Set(['Owner', 'General Manager', 'Superintendent / PIC', 'System Administrator'])

const has = (s: StaffAccess, role: AppRole) => s.assignments.some((a) => a.role === role)
const gmPremises = (s: StaffAccess) =>
  new Set(s.assignments.flatMap((a) => (a.role === 'General Manager' && a.premisesId !== null ? [a.premisesId] : [])))

/** Staff lists: Owners and General Managers. */
export function canSeeStaff(actor: StaffAccess): boolean {
  return has(actor, 'Owner') || has(actor, 'General Manager')
}

/**
 * Seeing one user: an Owner sees everyone; a General Manager sees users with an assignment at one
 * of their premises. `target` holds the user's current and future assignments.
 */
export function canSeeUser(actor: StaffAccess, target: StaffAccess): boolean {
  if (has(actor, 'Owner')) return true
  const mine = gmPremises(actor)
  return target.assignments.some((a) => a.premisesId !== null && mine.has(a.premisesId))
}

/** Giving (or ending) a role at a premises. */
export function canAssignRole(actor: StaffAccess, assignment: { role: AppRole; premisesId: string | null }): boolean {
  if (has(actor, 'Owner')) return true
  if (OWNER_ASSIGNED_ROLES.has(assignment.role)) return false
  return assignment.premisesId !== null && gmPremises(actor).has(assignment.premisesId)
}

/**
 * Changing a user's details or status (suspend, reactivate), or creating their login. Never yourself.
 * A General Manager only for staff whose every assignment is at one of their premises and in a role
 * they could assign. `target` holds the user's current and future assignments.
 */
export function canManageUser(actor: StaffAccess, target: StaffAccess): boolean {
  if (actor.userId === target.userId) return false
  if (has(actor, 'Owner')) return true
  if (!has(actor, 'General Manager') || target.assignments.length === 0) return false
  return target.assignments.every((a) => canAssignRole(actor, a))
}

export type RoleAssignmentProblem = 'role_premises_required' | 'role_premises_not_allowed' | 'role_starts_in_past' | 'role_ends_before_start'

/**
 * What is wrong with a new role assignment, if anything. Days are business days (YYYY-MM-DD,
 * Africa/Dar_es_Salaam), inclusive. A role never starts in the past: back-dating would rewrite who was
 * allowed to sell on days already traded (offline sales are checked against these dates).
 * `effectiveTo` may be the day before `effectiveFrom`: an assignment that never applies.
 */
export function roleAssignmentProblem(
  a: { role: AppRole; premisesId: string | null; effectiveFrom: string; effectiveTo: string | null },
  today: string,
): RoleAssignmentProblem | null {
  if (locksPremises(a.role) && a.premisesId === null) return 'role_premises_required'
  if (!locksPremises(a.role) && a.premisesId !== null) return 'role_premises_not_allowed'
  if (a.effectiveFrom < today) return 'role_starts_in_past'
  if (a.effectiveTo !== null && a.effectiveTo < previousDay(a.effectiveFrom)) return 'role_ends_before_start'
  return null
}

/**
 * The earliest last day an assignment may be given when it is ended today: today. Offline sales are
 * checked by business day, so ending a role "from today" would send that day's earlier sales to
 * review (security review of PR A, decided 6 Dec 2026). To cut someone off at once, suspend them.
 */
export function earliestLastDay(today: string): string {
  return today
}

/**
 * Lifting a suspension: an Owner always; a General Manager only one a General Manager imposed
 * (decided 6 Dec 2026). `suspendedBy` is the role recorded with the suspension; unknown → Owner only.
 */
export function canLiftSuspension(actor: StaffAccess, suspendedBy: AppRole | null): boolean {
  if (has(actor, 'Owner')) return true
  return has(actor, 'General Manager') && suspendedBy === 'General Manager'
}

/** The day before a YYYY-MM-DD day. */
export function previousDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}
