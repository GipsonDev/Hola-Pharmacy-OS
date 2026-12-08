import type { AppRole } from '@hola/domain'
import { rolesAtPremises } from './identity.ts'

/** Roles that may make a sale at the counter (decided 3 Dec 2026). */
export const SELLING_ROLES: ReadonlySet<AppRole> = new Set(['Cashier', 'Superintendent / PIC', 'PharmTech'])

/** Facts about an offline sale's actor, as they were when the sale happened. */
export type ActorFacts = {
  /** The actor is a user of the organization that is syncing. */
  inOrganization: boolean
  /** Status at occurredAt from the status history; null if the account did not exist yet. */
  statusAtOccurredAt: 'Active' | 'Suspended' | null
  /** All role assignments with their effective business days (YYYY-MM-DD, inclusive). */
  assignments: ReadonlyArray<{ role: AppRole; premisesId: string | null; effectiveFrom: string; effectiveTo: string | null }>
}

export type ActorCheck = { result: 'ok' } | { result: 'rejected' | 'review_required'; reason: string }

/** The business day of an instant in Tanzania (Africa/Dar_es_Salaam), as YYYY-MM-DD. */
export function businessDay(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Dar_es_Salaam', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
}

/**
 * Who may have made an offline sale (Step 1.3, decided 3 Dec 2026):
 * - not a user of the syncing organization → rejected;
 * - no account yet, or suspended, at occurredAt → review_required (a later suspension has no effect);
 * - not assigned, on the sale's business day, to the terminal's premises with a selling role → review_required.
 * The sale already happened at the counter, so anything doubtful goes to review rather than being discarded.
 */
export function checkSaleActor(facts: ActorFacts, terminalPremisesId: string, occurredAt: Date): ActorCheck {
  if (!facts.inOrganization) return { result: 'rejected', reason: 'Actor is not a user of this organization' }
  if (facts.statusAtOccurredAt === null) return { result: 'review_required', reason: 'Actor had no account when the sale happened' }
  if (facts.statusAtOccurredAt === 'Suspended') return { result: 'review_required', reason: 'Actor was suspended when the sale happened' }

  const day = businessDay(occurredAt)
  const active = facts.assignments.filter((a) => a.effectiveFrom <= day && (a.effectiveTo === null || a.effectiveTo >= day))
  const roles = rolesAtPremises({ userId: 'actor', assignments: active }, terminalPremisesId)
  if (!roles.some((r) => SELLING_ROLES.has(r)))
    return { result: 'review_required', reason: 'Actor was not assigned to this premises with a selling role when the sale happened' }
  return { result: 'ok' }
}
