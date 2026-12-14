import type { Premises, ProfessionalCredential, SaleCommittedV1 } from '@hola/domain'
import { checkSaleActor, premisesActivationIssues, saleLineIssues, type ActorFacts, type SaleLineFacts } from '@hola/rules'
import type { SequenceFacts, SyncStore } from './store.ts'

/**
 * Offline event outcomes (spec §11.4): never silently discard an event.
 */
export type SyncOutcome =
  | { status: 'accepted' }
  | { status: 'accepted_with_exception'; exceptions: string[] }
  | { status: 'rejected'; reasons: string[] }
  | { status: 'review_required'; reasons: string[] }

export const SEQUENCE_REUSED = 'sequence reused (terminal data reset?)'
export const EVENT_ID_REUSED = 'event id reused with different content'
export const OCCURRED_IN_FUTURE = 'occurredAt is in the future'
export const OCCURRED_BEFORE_ENROLMENT = 'occurredAt is before the terminal was enrolled'
export const OCCURRED_OUT_OF_ORDER = 'occurredAt is earlier than a lower-sequence event of this terminal'
/** Clock tolerance between a terminal and the server. */
export const CLOCK_SKEW_MS = 5 * 60_000

/** Everything the server knows when it re-checks a sale; nothing here comes from the event itself. */
export type SaleContext = {
  organizationId: string
  /** The authenticated terminal and its premises. */
  terminalId: string
  terminalPremisesId: string
  /** When the terminal was enrolled (ISO); a sale cannot have happened before. */
  terminalEnrolledAt: string | null
  /** The signed-in user who sent the batch. */
  syncedByUserId: string
  premises: Premises | undefined
  credentials: ReadonlyArray<ProfessionalCredential>
  /** The premises' named PIC as they are now (null if none is named). */
  pic: ActorFacts | null
  actor: ActorFacts
  /** Each line's product and batch as the server knows them now, in line order (Step 2.4 PR B). */
  lineFacts: ReadonlyArray<SaleLineFacts>
  now: Date
}

/**
 * Decide what happens to a replayed sale. Rejected: it cannot belong here at all (another
 * terminal or premises, an actor from another organization). Review required: it happened at
 * the counter but something is doubtful. Each line's product and batch are re-checked (saleLineIssues, Step 2.4
 * PR B): dated facts at the time of the sale, the rest as they are now; any issue sends the sale to review, never
 * rejected. Price and stock checks, and posting the sale to the ledger, follow in Phase 4/5.
 */
export function decideSale(event: SaleCommittedV1, ctx: SaleContext, seq: SequenceFacts): SyncOutcome {
  if (event.terminalId !== ctx.terminalId) return { status: 'rejected', reasons: ['Event terminal does not match the authenticated device'] }
  if (event.premisesId !== ctx.terminalPremisesId) return { status: 'rejected', reasons: ['Event premises does not match the terminal\'s premises'] }
  const actor = checkSaleActor(ctx.actor, ctx.terminalPremisesId, new Date(event.occurredAt))
  if (actor.result === 'rejected') return { status: 'rejected', reasons: [actor.reason] }

  const review: string[] = []
  const exceptions: string[] = []
  if (actor.result === 'review_required') review.push(actor.reason)

  // occurredAt comes from the terminal: it decides the actor rule, so it must be plausible.
  const occurred = new Date(event.occurredAt).getTime()
  if (occurred > ctx.now.getTime() + CLOCK_SKEW_MS) review.push(OCCURRED_IN_FUTURE)
  if (ctx.terminalEnrolledAt && occurred < new Date(ctx.terminalEnrolledAt).getTime() - CLOCK_SKEW_MS) review.push(OCCURRED_BEFORE_ENROLMENT)
  // Same tolerance as above, so a terminal clock corrected backwards (NTP) does not flood the review queue.
  if (seq.latestEarlierOccurredAt && occurred < new Date(seq.latestEarlierOccurredAt).getTime() - CLOCK_SKEW_MS) review.push(OCCURRED_OUT_OF_ORDER)
  if (seq.sequenceReused) review.push(SEQUENCE_REUSED)
  else if (event.sequence > seq.lastSequence + 1)
    exceptions.push(`Sequence gap on ${event.terminalId}: expected ${seq.lastSequence + 1}, received ${event.sequence}`)

  const gate = premisesActivationIssues(ctx.premises, ctx.credentials, ctx.pic, ctx.now)
  if (gate.length) review.push(`Not ready to sell: ${gate.join('; ')}`)
  if (ctx.premises) {
    const facts = { premisesCategory: ctx.premises.category, occurredAt: new Date(event.occurredAt), replayedAt: ctx.now }
    event.lines.forEach((line, i) => {
      for (const issue of saleLineIssues(line, ctx.lineFacts[i] ?? { product: undefined, batch: undefined }, facts)) review.push(`Line ${i + 1}: ${issue}`)
    })
  }
  const lineTotal = event.lines.reduce((sum, l) => sum + l.unitPrice * l.packQuantity, 0)
  if (event.total !== lineTotal - event.discount) review.push('Line totals do not match the sale total')

  if (review.length) return { status: 'review_required', reasons: [...review, ...exceptions] }
  return exceptions.length ? { status: 'accepted_with_exception', exceptions } : { status: 'accepted' }
}

/** Claim, then decide once (the store guarantees a duplicate never reaches decideSale). */
export async function processSaleEvent(
  event: SaleCommittedV1,
  ctx: SaleContext,
  store: SyncStore,
  onDecide?: (eventId: string) => void,
): Promise<{ outcome: SyncOutcome; duplicate: boolean }> {
  return store.record(
    {
      organizationId: ctx.organizationId,
      eventId: event.eventId,
      terminalId: ctx.terminalId,
      sequence: event.sequence,
      schemaVersion: event.schemaVersion,
      eventType: event.type,
      premisesId: event.premisesId,
      actorUserId: event.actorUserId,
      occurredAt: event.occurredAt,
      syncedByUserId: ctx.syncedByUserId,
      payload: event,
    },
    (seq) => {
      onDecide?.(event.eventId)
      return decideSale(event, ctx, seq)
    },
  )
}
