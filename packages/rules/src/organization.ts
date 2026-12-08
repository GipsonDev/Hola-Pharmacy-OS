import { canUsePremises } from './access.ts'
import type { StaffAccess } from './identity.ts'

/**
 * Who may manage the organization's structure (spec §4, Phase 1 Step 1.4). Pure rules shared by
 * the API (which enforces them) and the back office (which only hides what the API would refuse).
 */

const roles = (s: StaffAccess) => new Set(s.assignments.map((a) => a.role))
const assignedPremises = (s: StaffAccess) => s.assignments.flatMap((a) => (a.premisesId === null ? [] : [a.premisesId]))
const isGeneralManagerOf = (s: StaffAccess, premisesId: string) =>
  s.assignments.some((a) => a.role === 'General Manager' && a.premisesId === premisesId)

/** Legal entities and warehouses: create and edit. Owner only. */
export function canManageOrganizationStructure(s: StaffAccess): boolean {
  return roles(s).has('Owner')
}

/** New premises are an Owner decision (licensing, legal entity). */
export function canCreatePremises(s: StaffAccess): boolean {
  return roles(s).has('Owner')
}

/** Legal entities and warehouses: read. Owner and General Managers. */
export function canSeeOrganizationStructure(s: StaffAccess): boolean {
  const r = roles(s)
  return r.has('Owner') || r.has('General Manager')
}

/** Editing a premises' details: an Owner, or a General Manager assigned to that premises. */
export function canEditPremises(s: StaffAccess, premisesId: string): boolean {
  return roles(s).has('Owner') || isGeneralManagerOf(s, premisesId)
}

/** Seeing a premises: anyone who may use it (staff only their assigned ones; never the System Administrator). */
export function canViewPremises(s: StaffAccess, premisesId: string): boolean {
  const assigned = assignedPremises(s)
  return [...roles(s)].some((role) => canUsePremises(role, assigned, premisesId))
}

/** Stock locations: at a premises an Owner or its General Manager; in a warehouse the Owner only. */
export function canManageLocationsAt(s: StaffAccess, where: { premisesId?: string; warehouseId?: string }): boolean {
  if (roles(s).has('Owner')) return true
  if (where.warehouseId !== undefined) return false
  return where.premisesId !== undefined && isGeneralManagerOf(s, where.premisesId)
}

/**
 * A warehouse is never a selling premises: its locations are non-sellable. So are quarantine and
 * in-transit locations anywhere (the database enforces both).
 */
export function locationMustBeNonSellable(l: { warehouseId?: string; premisesId?: string; kind: string }): boolean {
  return l.warehouseId !== undefined || l.kind === 'Quarantine' || l.kind === 'In transit'
}

/**
 * Whether a new location sells when nobody says. A receiving bay holds goods not yet checked in,
 * so it starts non-sellable too; unlike the cases above, an Owner or GM may still choose to sell from it.
 */
export function locationSellableByDefault(l: { warehouseId?: string; premisesId?: string; kind: string }): boolean {
  return !locationMustBeNonSellable(l) && l.kind !== 'Receiving bay'
}
