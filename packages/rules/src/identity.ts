import type { AppRole } from '@hola/domain'
import { canUsePremises } from './access.ts'

/** A user's current role assignments. `premisesId` is null for organization-wide roles. */
export type StaffAccess = {
  userId: string
  assignments: ReadonlyArray<{ role: AppRole; premisesId: string | null }>
}

/** Roles that must use MFA at sign-in (ADR 0004 §1, answer 1). */
export const MFA_REQUIRED_ROLES: ReadonlySet<AppRole> = new Set([
  'Owner',
  'General Manager',
  'System Administrator',
  'Superintendent / PIC',
])

export function requiresMfa(roles: ReadonlyArray<AppRole>): boolean {
  return roles.some((r) => MFA_REQUIRED_ROLES.has(r))
}

const assignedPremises = (s: StaffAccess): string[] =>
  s.assignments.flatMap((a) => (a.premisesId === null ? [] : [a.premisesId]))

/** The roles `staff` may exercise at `premisesId` (spec §5, AC-02). */
export function rolesAtPremises(staff: StaffAccess, premisesId: string): AppRole[] {
  const assigned = assignedPremises(staff)
  const roles = [...new Set(staff.assignments.map((a) => a.role))]
  return roles.filter((role) => canUsePremises(role, assigned, premisesId))
}

/** Roles a General Manager may never unlock: only an Owner can (PIC decided 2 Dec 2026). */
const OWNER_ONLY_UNLOCK: ReadonlySet<AppRole> = new Set(['Owner', 'General Manager', 'System Administrator', 'Superintendent / PIC'])

/**
 * Who may clear a password lockout (ADR 0004, condition d):
 * - never yourself, and never an Owner: Owners unlock themselves through MFA recovery
 *   (or the database owner's break-glass);
 * - an Owner may unlock any other user;
 * - a General Manager may unlock staff who hold no manager role and no Superintendent / PIC
 *   role, and whose every assigned premises is one the General Manager is assigned to.
 * Fails closed otherwise.
 */
export function canUnlockUser(actor: StaffAccess, target: StaffAccess): boolean {
  if (actor.userId === target.userId) return false
  const targetRoles = target.assignments.map((a) => a.role)
  if (targetRoles.includes('Owner')) return false

  const actorRoles = actor.assignments.map((a) => a.role)
  if (actorRoles.includes('Owner')) return true

  if (!actorRoles.includes('General Manager')) return false
  if (targetRoles.some((r) => OWNER_ONLY_UNLOCK.has(r))) return false
  const gmPremises = new Set(
    actor.assignments.flatMap((a) => (a.role === 'General Manager' && a.premisesId !== null ? [a.premisesId] : [])),
  )
  const targetPremises = assignedPremises(target)
  if (targetPremises.length === 0) return false
  if (target.assignments.some((a) => a.premisesId === null)) return false
  return targetPremises.every((p) => gmPremises.has(p))
}

/**
 * Who may register or revoke a POS terminal at a premises (ADR 0004 §2): an Owner, or a
 * General Manager assigned to that premises (AC-02). Fails closed.
 */
export function canManageTerminals(staff: StaffAccess, premisesId: string): boolean {
  const roles = rolesAtPremises(staff, premisesId)
  return roles.includes('Owner') || roles.includes('General Manager')
}
