import type { AppRole, BatchStatus } from '@hola/domain'
import { pharmacistInChargeAt, type CredentialFacts } from './credentials.ts'
import type { StaffAccess } from './identity.ts'
import { stockBuckets, type StockBuckets } from './stock.ts'

/**
 * Batches (spec §7.2, §7.5; Phase 2 Step 2.5 PR A, decided 14 Dec 2026, provisional until the superintendent
 * pharmacist signs off). A batch's status is organization-wide, so changing it is narrow (reviews of Step 2.5 PR A):
 * blocking it (quarantine, suspend, damage) or recalling it is for the Owner or the Superintendent / PIC at a
 * premises holding it; unblocking it (release, un-suspend) needs the pharmacist in charge at EVERY premises holding
 * stock of it, and is refused while a warehouse holds some (no pharmacist in charge there yet). Anyone else with a
 * doubt about stock at their premises moves it to a quarantine location. Migration 0025 enforces the moves and
 * the unblocking.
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

/** May create a batch (it holds no stock until a posting places some). */
const CREATORS: ReadonlyArray<AppRole> = ['Owner', 'General Manager', 'Superintendent / PIC', 'Inventory Officer']
/** May block or recall a whole batch, organization-wide. */
const BLOCKERS: ReadonlyArray<AppRole> = ['Owner', 'Superintendent / PIC']
/** A role from `roles` held at one of `premisesIds`, or the Owner. With no premises (held only at a warehouse, or nowhere), the Owner only (decided 14 Dec 2026). */
const holdsAt = (s: StaffAccess, roles: ReadonlyArray<AppRole>, premisesIds: ReadonlyArray<string>) =>
  s.assignments.some((a) => roles.includes(a.role) && (a.role === 'Owner' ? a.premisesId === null : a.premisesId !== null && premisesIds.includes(a.premisesId)))

/** Where a batch is held now: premises with stock of it, and whether a warehouse holds some. */
export type BatchHolding = { premises: ReadonlyArray<string>; warehouse: boolean }

/**
 * Whether `s` may move a batch from `from` to `to`. Unblocking needs the pharmacist in charge at every premises
 * holding it (or at some premises if none holds it) and no stock at a warehouse.
 */
export function canChangeBatchStatus(
  s: StaffAccess,
  credentials: ReadonlyArray<CredentialFacts>,
  from: BatchStatus,
  to: BatchStatus,
  holding: BatchHolding,
  today: string,
): boolean {
  if (!batchMoveAllowed(from, to)) return false
  if (to === 'Available') {
    if (holding.warehouse) return false
    if (holding.premises.length === 0) return s.assignments.some((a) => a.premisesId !== null && pharmacistInChargeAt(s, credentials, a.premisesId, today))
    return holding.premises.every((p) => pharmacistInChargeAt(s, credentials, p, today))
  }
  return holdsAt(s, BLOCKERS, holding.premises)
}

/** Creating a batch (it holds no stock until a posting places some): an approver or Inventory Officer anywhere, or the Owner. */
export function canCreateBatch(s: StaffAccess): boolean {
  return s.assignments.some((a) => CREATORS.includes(a.role))
}

/** Reading a batch with its history and holdings: whoever may create batches (the history names people and reasons). */
export const canReadBatch = canCreateBatch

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
