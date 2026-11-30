import type { Premises, ProfessionalCredential, SaleCommittedV1 } from '@hola/domain'
import { premisesActivationIssues } from '@hola/rules'
import type { SyncStore } from './store.ts'

/**
 * Offline event outcomes (spec §11.4): never silently discard an event.
 */
export type SyncOutcome =
  | { status: 'accepted' }
  | { status: 'accepted_with_exception'; exceptions: string[] }
  | { status: 'rejected'; reasons: string[] }
  | { status: 'review_required'; reasons: string[] }

export type SaleContext = {
  premises: Premises | undefined
  credentials: ReadonlyArray<ProfessionalCredential>
  now: Date
}

/**
 * Decide what happens to a replayed sale. This first version checks idempotency,
 * sequence gaps and the premises gate; eligibility, batch and stock checks
 * follow in Phase 4 (see docs/backlog).
 */
export async function processSaleEvent(
  event: SaleCommittedV1,
  context: SaleContext,
  store: SyncStore,
): Promise<{ outcome: SyncOutcome; duplicate: boolean }> {
  const previous = await store.findOutcome(event.eventId)
  if (previous) return { outcome: previous, duplicate: true }

  const exceptions: string[] = []
  const last = await store.lastSequence(event.terminalId)
  if (event.sequence > last + 1) {
    exceptions.push(`Sequence gap on ${event.terminalId}: expected ${last + 1}, received ${event.sequence}`)
  }

  const gate = premisesActivationIssues(context.premises, context.credentials, context.now)
  if (gate.length) {
    // The sale already happened at the counter: keep it for human review rather than discard it.
    const outcome: SyncOutcome = { status: 'review_required', reasons: [`Not ready to sell: ${gate.join('; ')}`, ...exceptions] }
    await store.save(event.eventId, event.terminalId, event.sequence, outcome)
    return { outcome, duplicate: false }
  }

  const lineTotal = event.lines.reduce((sum, l) => sum + l.unitPrice * l.packQuantity, 0)
  if (event.total !== lineTotal - event.discount) {
    const outcome: SyncOutcome = { status: 'review_required', reasons: ['Line totals do not match the sale total', ...exceptions] }
    await store.save(event.eventId, event.terminalId, event.sequence, outcome)
    return { outcome, duplicate: false }
  }

  const outcome: SyncOutcome = exceptions.length ? { status: 'accepted_with_exception', exceptions } : { status: 'accepted' }
  await store.save(event.eventId, event.terminalId, event.sequence, outcome)
  return { outcome, duplicate: false }
}
