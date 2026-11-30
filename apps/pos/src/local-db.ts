import Dexie, { type EntityTable } from 'dexie'
import type { OfflineEvent } from '@hola/domain'

/**
 * Local terminal storage (spec §11.1). Dexie over IndexedDB, behind the
 * TerminalStore interface so it can be swapped for SQLite-WASM later
 * without touching screens.
 *
 * The local cache is a bounded snapshot, never the source of truth for stock.
 */
export type OutboxStatus = 'pending' | 'accepted' | 'accepted_with_exception' | 'rejected' | 'review_required'

export type OutboxRow = {
  eventId: string
  sequence: number
  event: OfflineEvent
  status: OutboxStatus
  attempts: number
  lastError: string | null
  createdAt: string
}

type Meta = { key: string; value: number | string }

export class TerminalDb extends Dexie {
  outbox!: EntityTable<OutboxRow, 'eventId'>
  meta!: EntityTable<Meta, 'key'>

  constructor(name = 'hola-terminal') {
    super(name)
    this.version(1).stores({
      outbox: 'eventId, &sequence, status',
      meta: 'key',
    })
  }
}

/** Ask the browser not to evict our data under storage pressure. */
export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false
  return (await navigator.storage.persisted()) || navigator.storage.persist()
}
