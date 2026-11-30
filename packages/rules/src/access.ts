import type { AppRole } from '@hola/domain'

/**
 * Premises scoping for staff roles (spec §5, AC-02).
 * Ported from the prototype (src/lib/role-personas.js) after Prompt 2.
 * General Managers are locked to their assigned premises too, as §5 gives
 * them "assigned branches"; only the Owner sees every premises.
 */
const PREMISES_LOCKED_ROLES: ReadonlySet<AppRole> = new Set([
  'General Manager',
  'Superintendent / PIC',
  'PharmTech',
  'Inventory Officer',
  'Cashier',
])

export function locksPremises(role: AppRole): boolean {
  return PREMISES_LOCKED_ROLES.has(role)
}

/**
 * Fails closed: a locked role with no assignment can use no premises.
 * `assigned` is the set of premises ids the user is assigned to.
 */
export function canUsePremises(
  role: AppRole,
  assigned: ReadonlyArray<string>,
  target: string | undefined,
): boolean {
  if (target === undefined) return false
  if (role === 'System Administrator') return false // technical admin has no business-data access by default
  return !locksPremises(role) || assigned.includes(target)
}

/** Actions that need a reason code and audit record (spec §5.2). */
export const HIGH_RISK_ACTIONS = [
  'price.override',
  'stock.adjust',
  'stock.writeOff',
  'sale.refund',
  'batch.manualSelect',
  'controlled.dispense',
  'supplier.change',
  'rule.change',
] as const
export type HighRiskAction = (typeof HIGH_RISK_ACTIONS)[number]

const APPROVERS: Record<HighRiskAction, ReadonlyArray<AppRole>> = {
  'price.override': ['Owner', 'General Manager'],
  'stock.adjust': ['Owner', 'General Manager', 'Superintendent / PIC'],
  'stock.writeOff': ['Owner', 'General Manager', 'Superintendent / PIC'],
  'sale.refund': ['Owner', 'General Manager'],
  'batch.manualSelect': ['Owner', 'General Manager', 'Superintendent / PIC'],
  'controlled.dispense': ['Superintendent / PIC'],
  'supplier.change': ['Owner', 'General Manager'],
  'rule.change': ['Superintendent / PIC'],
}

export function canApprove(role: AppRole, action: HighRiskAction): boolean {
  return APPROVERS[action].includes(role)
}
