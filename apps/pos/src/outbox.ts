import { uuidv7, type SaleCommittedV1 } from '@hola/domain'
import type { OutboxRow, OutboxStatus, TerminalDb } from './local-db.ts'

/**
 * Durable sale outbox (spec §11, AC-19, AC-23, AC-24).
 * A sale is committed locally in ONE IndexedDB transaction that also advances
 * the terminal's sequence, so a power cut leaves either a whole committed event
 * or nothing — never half a sale or a reused sequence number.
 */
export type TerminalStore = {
  commitSale(draft: Omit<SaleCommittedV1, 'eventId' | 'sequence' | 'type' | 'schemaVersion'>): Promise<OutboxRow>
  pending(): Promise<OutboxRow[]>
  markResult(eventId: string, status: Exclude<OutboxStatus, 'pending'>, detail?: string): Promise<void>
  markAttemptFailed(eventId: string, error: string): Promise<void>
  counts(): Promise<Record<OutboxStatus, number>>
}

export function dexieTerminalStore(db: TerminalDb): TerminalStore {
  return {
    async commitSale(draft) {
      return db.transaction('rw', db.outbox, db.meta, async () => {
        const current = await db.meta.get('sequence')
        const sequence = (typeof current?.value === 'number' ? current.value : 0) + 1
        const event: SaleCommittedV1 = { ...draft, type: 'sale.committed', schemaVersion: 1, eventId: uuidv7(), sequence }
        const row: OutboxRow = {
          eventId: event.eventId,
          sequence,
          event,
          status: 'pending',
          attempts: 0,
          lastError: null,
          createdAt: new Date().toISOString(),
        }
        await db.outbox.add(row)
        await db.meta.put({ key: 'sequence', value: sequence })
        return row
      })
    },
    async pending() {
      return db.outbox.where('status').equals('pending').sortBy('sequence')
    },
    async markResult(eventId, status, detail) {
      await db.outbox.update(eventId, { status, lastError: detail ?? null })
    },
    async markAttemptFailed(eventId, error) {
      await db.outbox.where('eventId').equals(eventId).modify((row) => {
        row.attempts += 1
        row.lastError = error
      })
    },
    async counts() {
      const all = await db.outbox.toArray()
      const counts: Record<OutboxStatus, number> = {
        pending: 0,
        accepted: 0,
        accepted_with_exception: 0,
        rejected: 0,
        review_required: 0,
      }
      for (const row of all) counts[row.status] += 1
      return counts
    },
  }
}
