import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { offlineEvent, UUID_PATTERN, type Premises, type ProfessionalCredential } from '@hola/domain'
import type { ActorFacts, SaleLineFacts } from '@hola/rules'
import { processSaleEvent } from './service.ts'
import type { SyncStore } from './store.ts'

/**
 * Who is syncing: the signed-in user AND the enrolled terminal (Step 1.2), never the request body
 * (spec §13.1, AC-01, AC-02). Loaders read the caller's organization only.
 */
export type SyncCaller = {
  organizationId: string
  /** The signed-in user who sends the batch. */
  userId: string
  terminalId: string
  terminalPremisesId: string
  /** ISO time the terminal was enrolled. */
  terminalEnrolledAt: string | null
  loadPremises(premisesId: string): Promise<Premises | undefined>
  loadCredentials(premisesId: string): Promise<ProfessionalCredential[]>
  loadActor(actorUserId: string, occurredAt: string): Promise<ActorFacts>
  /** What the server knows now about each line's product (at this premises) and batch, in line order (Step 2.4 PR B). */
  loadSaleLineFacts(premisesId: string, lines: ReadonlyArray<{ productId: string; batchId: string }>): Promise<SaleLineFacts[]>
}
/** Kept for older imports. */
export type Caller = SyncCaller

export type SyncDeps = {
  store: SyncStore
  authenticate(headers: Record<string, string | string[] | undefined>, req: FastifyRequest): Promise<SyncCaller | null>
  /** Tests: called each time a sale is actually decided (never for a duplicate). */
  onDecide?: (eventId: string) => void
  /** With the identity module the route needs a user AND a terminal (caller hook option). */
  requireTerminal?: boolean
}

const batchBody = z.object({ events: z.array(z.unknown()).min(1).max(500) })

export const syncRoutes: FastifyPluginAsync<{ deps: SyncDeps }> = async (app, { deps }) => {
  app.post('/events', { config: { requireTerminal: deps.requireTerminal === true } }, async (req, reply) => {
    const caller = await deps.authenticate(req.headers, req)
    if (!caller) return reply.status(401).send({ error: { code: 'unauthenticated', message: 'Sign in required' } })

    const body = batchBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: { code: 'invalid_body', message: 'Expected { events: [...] }' } })

    const results = []
    for (const raw of body.data.events) {
      const parsed = offlineEvent.safeParse(raw)
      const ids = parsed.success && UUID_PATTERN.test(parsed.data.premisesId) && UUID_PATTERN.test(parsed.data.actorUserId)
      if (!parsed.success || !ids) {
        // Not recordable as given; the terminal keeps it and shows it as rejected (never silently dropped).
        // Logged without its content, so it can be traced.
        req.log.warn({ sync: { reason: 'invalid_event', terminalId: caller.terminalId, organizationId: caller.organizationId } }, 'sync event rejected as invalid')
        results.push({ eventId: (raw as { eventId?: string })?.eventId ?? null, outcome: { status: 'rejected', reasons: ['Invalid event schema'] } })
        continue
      }
      const event = parsed.data
      // Loaded for the terminal's premises: the event's own premises claim is checked, not trusted.
      const premises = await caller.loadPremises(caller.terminalPremisesId)
      const now = new Date()
      const { outcome, duplicate } = await processSaleEvent(
        event,
        {
          organizationId: caller.organizationId,
          terminalId: caller.terminalId,
          terminalPremisesId: caller.terminalPremisesId,
          terminalEnrolledAt: caller.terminalEnrolledAt,
          syncedByUserId: caller.userId,
          premises,
          credentials: await caller.loadCredentials(caller.terminalPremisesId),
          // The named PIC as they are now: still Active and holding the PIC role there (review of Step 1.6).
          pic: premises?.picUserId ? await caller.loadActor(premises.picUserId, now.toISOString()) : null,
          actor: await caller.loadActor(event.actorUserId, event.occurredAt),
          // Each line's product and batch as the server knows them, at the terminal's premises (Step 2.4 PR B).
          lineFacts: await caller.loadSaleLineFacts(caller.terminalPremisesId, event.lines),
          now,
        },
        deps.store,
        deps.onDecide,
      )
      results.push({ eventId: event.eventId, outcome, duplicate })
    }
    return { results }
  })
}
