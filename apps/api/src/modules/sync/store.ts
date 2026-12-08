import { EVENT_ID_REUSED, type SyncOutcome } from './service.ts'

/** What the store knows about the terminal's other events when this one is decided. */
export type SequenceFacts = {
  /** Highest sequence of this terminal's other events that were not rejected. */
  lastSequence: number
  /** Another, non-rejected event of this terminal already used this sequence number. */
  sequenceReused: boolean
  /** Latest occurredAt (ISO) among this terminal's non-rejected events with a LOWER sequence. */
  latestEarlierOccurredAt: string | null
}

export type EventToRecord = {
  organizationId: string
  eventId: string
  /** The authenticated terminal (from its token), not the event's own claim. */
  terminalId: string
  sequence: number
  schemaVersion: number
  eventType: string
  premisesId: string
  actorUserId: string
  occurredAt: string
  /** The signed-in user who sent the batch. */
  syncedByUserId: string
  payload: unknown
}

/**
 * Persistence for processed offline events (spec §11.4, AC-18).
 * record() CLAIMS the event first: if the SAME event (terminal, sequence, payload) was already
 * recorded, it returns the stored outcome with duplicate: true and never runs decide(). If the id
 * was used by a DIFFERENT event, it keeps the newcomer as a conflict and answers review_required
 * (never a silent drop). Otherwise it runs decide() exactly once and stores the outcome. Production: offline_sync_events in Postgres, one transaction per event.
 */
export type SyncStore = {
  record(event: EventToRecord, decide: (facts: SequenceFacts) => SyncOutcome): Promise<{ outcome: SyncOutcome; duplicate: boolean }>
}

/** For unit tests: the same contract in memory. */
export function inMemorySyncStore(): SyncStore {
  const rows = new Map<string, { terminalId: string; sequence: number; occurredAt: string; payload: string; outcome: SyncOutcome }>()
  const key = (org: string, eventId: string) => `${org}:${eventId}`
  return {
    async record(event, decide) {
      const existing = rows.get(key(event.organizationId, event.eventId))
      if (existing) {
        const same = existing.terminalId === event.terminalId && existing.sequence === event.sequence && existing.payload === JSON.stringify(event.payload)
        return same ? { outcome: existing.outcome, duplicate: true } : { outcome: { status: 'review_required', reasons: [EVENT_ID_REUSED] }, duplicate: false }
      }
      const others = [...rows.entries()]
        .filter(([k, r]) => k.startsWith(`${event.organizationId}:`) && r.terminalId === event.terminalId && r.outcome.status !== 'rejected')
        .map(([, r]) => r)
      const outcome = decide({
        lastSequence: Math.max(0, ...others.map((r) => r.sequence)),
        sequenceReused: others.some((r) => r.sequence === event.sequence),
        latestEarlierOccurredAt:
          others.filter((r) => r.sequence < event.sequence).map((r) => r.occurredAt).sort().at(-1) ?? null,
      })
      rows.set(key(event.organizationId, event.eventId), {
        terminalId: event.terminalId,
        sequence: event.sequence,
        occurredAt: new Date(event.occurredAt).toISOString(),
        payload: JSON.stringify(event.payload),
        outcome,
      })
      return { outcome, duplicate: false }
    },
  }
}
