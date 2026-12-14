import type { BatchBalance } from '@hola/domain'
import { isOnOrBefore, parseDay } from './dates.ts'

/**
 * Splits a batch's physical quantity into buckets that always add up (spec §7, AC-07).
 * physical = available + reserved + quarantined + expired
 *
 * Fixes the prototype bug where an expired batch appeared in no column
 * (Make Prompt 8): expired stock now has its own bucket.
 */
export type StockBuckets = {
  physical: number
  available: number
  reserved: number
  quarantined: number
  expired: number
}

export function stockBuckets(batch: BatchBalance, at: Date, pendingReservation = 0): StockBuckets {
  const physical = Math.max(0, batch.physical)
  const empty = { physical, available: 0, reserved: 0, quarantined: 0, expired: 0 }
  if (batch.status !== 'Available') return { ...empty, quarantined: physical }
  if (parseDay(batch.expiry) === null || isOnOrBefore(batch.expiry, at)) return { ...empty, expired: physical }
  const reserved = Math.min(physical, Math.max(0, batch.reserved) + Math.max(0, pendingReservation))
  return { ...empty, reserved, available: physical - reserved }
}

/** Is any of this batch sellable right now? */
export function isSellable(batch: BatchBalance, at: Date): boolean {
  return stockBuckets(batch, at).available > 0
}

/**
 * First-expiry-first-out among eligible batches (spec §7.3, AC-08).
 * FEFO is an allocation policy, not an eligibility check: callers must still
 * run product eligibility first.
 */
export function fefoOrder<T extends BatchBalance & { id: string }>(batches: ReadonlyArray<T>, at: Date): T[] {
  return batches
    .filter((b) => isSellable(b, at))
    .sort((a, b) => (parseDay(a.expiry) ?? 0) - (parseDay(b.expiry) ?? 0) || a.id.localeCompare(b.id))
}

/**
 * How many days ahead a coming expiry is flagged (decided 15 Dec 2026): a batch is near expiry within this many
 * days, the same horizon as the licence and credential renewal reminders (expiryReminders).
 */
export const EXPIRY_WARNING_DAYS = 90

/**
 * A batch's expiry against today's business day (both YYYY-MM-DD): expired on or before today (an unreadable
 * expiry counts as expired, as in stockBuckets), near within EXPIRY_WARNING_DAYS, otherwise ok.
 */
export function expiryState(expiry: string, today: string): 'expired' | 'near' | 'ok' {
  const e = parseDay(expiry)
  const t = parseDay(today)
  if (e === null || t === null || e <= t) return 'expired'
  return (e - t) / 86_400_000 <= EXPIRY_WARNING_DAYS ? 'near' : 'ok'
}
