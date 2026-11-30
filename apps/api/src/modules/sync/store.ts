import type { SyncOutcome } from './service.ts'

/** Persistence for processed offline events. Production uses offline_sync_events in Postgres. */
export type SyncStore = {
  /** Returns the stored outcome if this event was already processed (idempotent replay, AC-18). */
  findOutcome(eventId: string): Promise<SyncOutcome | undefined>
  lastSequence(terminalId: string): Promise<number>
  save(eventId: string, terminalId: string, sequence: number, outcome: SyncOutcome): Promise<void>
}

export function inMemorySyncStore(): SyncStore {
  const outcomes = new Map<string, SyncOutcome>()
  const sequences = new Map<string, number>()
  return {
    async findOutcome(eventId) {
      return outcomes.get(eventId)
    },
    async lastSequence(terminalId) {
      return sequences.get(terminalId) ?? 0
    },
    async save(eventId, terminalId, sequence, outcome) {
      outcomes.set(eventId, outcome)
      sequences.set(terminalId, Math.max(sequences.get(terminalId) ?? 0, sequence))
    },
  }
}
