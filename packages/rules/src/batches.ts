import type { AppRole, BatchStatus } from '@hola/domain'
import { pharmacistInChargeAt, type CredentialFacts } from './credentials.ts'
import type { StaffAccess } from './identity.ts'
import { stockBuckets, type StockBuckets } from './stock.ts'

/**
 * Batches (spec §7.2, §7.5; Phase 2 Step 2.5 PR A, decided 14 Dec 2026, provisional until the superintendent
 * pharmacist signs off). A batch's status is organization-wide. Blocking it (quarantine, suspend, damage) is open
 * to whoever may hold stock at a premises holding it; a recall is the Owner's or the pharmacist's; unblocking it
 * (release, un-suspend) needs the pharmacist in charge at EVERY premises holding stock of it. To block stock at
 * one premises only, move it to a quarantine location. Migration 0025 enforces the moves and the unblocking.
 */

const MOVES: Readonly<Record<BatchStatus, ReadonlyArray<BatchStatus>>> = {
  Available: ['Quarantined', 'Suspended', 'Recalled', 'Damaged'],
  Quarantined: ['Available', 'Recalled', 'Damaged'],
  Suspended: ['Available', 'Recalled'],
  // Final: the recall workflow (Phase 3) handles returns and disposal.
  Recalled: [],
  Damaged: [],
}

export function batchMoveAllowed(from: BatchStatus, to: BatchStatus): boolean {
  return MOVES[from].includes(to)
}

const BLOCKERS: ReadonlyArray<AppRole> = ['Owner', 'General Manager', 'Superintendent / PIC', 'Inventory Officer']
const holdsAt = (s: StaffAccess, roles: ReadonlyArray<AppRole>, premisesIds: ReadonlyArray<string>) =>
  s.assignments.some((a) => roles.includes(a.role) && (a.role === 'Owner' ? a.premisesId === null : a.premisesId !== null && (premisesIds.length === 0 || premisesIds.includes(a.premisesId))))

/**
 * Whether `s` may move a batch from `from` to `to`. `holding`: the premises holding stock of it now (any, if
 * none). Unblocking needs the pharmacist in charge at every one of them, or at some premises if none holds it.
 */
export function canChangeBatchStatus(
  s: StaffAccess,
  credentials: ReadonlyArray<CredentialFacts>,
  from: BatchStatus,
  to: BatchStatus,
  holding: ReadonlyArray<string>,
  today: string,
): boolean {
  if (!batchMoveAllowed(from, to)) return false
  if (to === 'Available') {
    if (holding.length === 0) return s.assignments.some((a) => a.premisesId !== null && pharmacistInChargeAt(s, credentials, a.premisesId, today))
    return holding.every((p) => pharmacistInChargeAt(s, credentials, p, today))
  }
  if (to === 'Recalled') return holdsAt(s, ['Owner', 'Superintendent / PIC'], holding)
  return holdsAt(s, BLOCKERS, holding)
}

/** Creating a batch (it holds no stock until a posting places some): an approver or Inventory Officer anywhere, or the Owner. */
export function canCreateBatch(s: StaffAccess): boolean {
  return s.assignments.some((a) => BLOCKERS.includes(a.role))
}

/** A batch number as printed on the pack: 1 to 40 characters, no leading or trailing space. */
export function batchNumberProblem(n: string): 'batch_number_invalid' | null {
  return n.length >= 1 && n.length <= 40 && n.trim() === n && n.trim().length > 0 ? null : 'batch_number_invalid'
}

/**
 * The inventory buckets of one batch at one location (AC-07; V2.1 §12): stock in a non-sellable location
 * (quarantine, in transit) is quarantined; otherwise stockBuckets decides (blocked, expired, reserved, available).
 * physical = available + reserved + quarantined + expired, always.
 */
export function locationBuckets(
  balance: { onHand: number; reserved: number },
  batch: { status: BatchStatus; expiry: string },
  location: { sellable: boolean },
  at: Date,
): StockBuckets {
  const b = stockBuckets({ physical: balance.onHand, reserved: balance.reserved, status: batch.status, expiry: batch.expiry }, at)
  if (location.sellable) return b
  return { physical: b.physical, available: 0, reserved: 0, quarantined: b.physical, expired: 0 }
}
