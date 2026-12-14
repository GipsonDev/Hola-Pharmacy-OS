import type { AppRole } from '@hola/domain'
import type { StaffAccess } from './identity.ts'

/**
 * Stock counts (spec §7.4; Phase 2 Step 2.5 PR B, decided 14 Dec 2026). A count sheet covers one location; the
 * counter counts blind (the expected quantity is never shown to them); each line's variance is the counted
 * quantity minus the ledger balance when that line was counted, so sales during the count do not distort it; a
 * line whose batch and location moved between the sheet being opened and the line being counted is flagged so the
 * approver can ask for a recount. A second person with an approver role at that premises approves the count,
 * never anyone who took part in it, the Owner included; only then are the variances posted (count_variance).
 */

const COUNTERS: ReadonlyArray<AppRole> = ['Inventory Officer', 'PharmTech', 'General Manager', 'Superintendent / PIC']
const APPROVERS: ReadonlyArray<AppRole> = ['General Manager', 'Superintendent / PIC']

const holdsAt = (s: StaffAccess, roles: ReadonlyArray<AppRole>, premisesId: string) =>
  s.assignments.some((a) => (a.role === 'Owner' && a.premisesId === null) || (roles.includes(a.role) && a.premisesId === premisesId))

/** Opens a count sheet at a location of `premisesId` and counts its lines. */
export function canCountAt(s: StaffAccess, premisesId: string): boolean {
  return holdsAt(s, COUNTERS, premisesId)
}

/** Approves or rejects a submitted count: an approver at that premises (or the Owner) who took no part in it. */
export function canApproveCount(
  s: StaffAccess,
  premisesId: string,
  count: { openedBy: string; submittedBy: string | null; countedBy: ReadonlyArray<string> },
): boolean {
  const tookPart = s.userId === count.openedBy || s.userId === count.submittedBy || count.countedBy.includes(s.userId)
  return !tookPart && holdsAt(s, APPROVERS, premisesId)
}

/** A counted quantity: whole base units, zero or more, within a Postgres integer. */
export function countedQuantityProblem(q: number): 'quantity_invalid' | null {
  return Number.isSafeInteger(q) && q >= 0 && q <= 2 ** 31 - 1 ? null : 'quantity_invalid'
}

/** The count_variance lines a count posts: counted minus the balance when each line was counted; zero posts nothing. */
export function countVariances(lines: ReadonlyArray<{ batchId: string; countedQty: number; balanceAtCount: number }>): Array<{ batchId: string; quantity: number }> {
  return lines.map((l) => ({ batchId: l.batchId, quantity: l.countedQty - l.balanceAtCount })).filter((l) => l.quantity !== 0)
}
