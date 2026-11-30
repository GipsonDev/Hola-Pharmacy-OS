import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import { offlineEvent, type Premises, type ProfessionalCredential } from '@hola/domain'
import { processSaleEvent } from './service.ts'
import type { SyncStore } from './store.ts'

/** Who is calling, derived from the authenticated session — never from the request body (spec §13.1). */
export type Caller = {
  organizationId: string
  userId: string
  terminalId: string
  loadPremises(premisesId: string): Promise<Premises | undefined>
  loadCredentials(premisesId: string): Promise<ProfessionalCredential[]>
}

export type SyncDeps = {
  store: SyncStore
  authenticate(headers: Record<string, string | string[] | undefined>): Promise<Caller | null>
}

const batchBody = z.object({ events: z.array(z.unknown()).min(1).max(500) })

export const syncRoutes: FastifyPluginAsync<{ deps: SyncDeps }> = async (app, { deps }) => {
  app.post('/events', async (req, reply) => {
    const caller = await deps.authenticate(req.headers)
    if (!caller) return reply.status(401).send({ error: { code: 'unauthenticated', message: 'Sign in required' } })

    const body = batchBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: { code: 'invalid_body', message: 'Expected { events: [...] }' } })

    const results = []
    for (const raw of body.data.events) {
      const parsed = offlineEvent.safeParse(raw)
      if (!parsed.success) {
        results.push({ eventId: (raw as { eventId?: string })?.eventId ?? null, outcome: { status: 'rejected', reasons: ['Invalid event schema'] } })
        continue
      }
      const event = parsed.data
      if (event.terminalId !== caller.terminalId) {
        results.push({ eventId: event.eventId, outcome: { status: 'rejected', reasons: ['Event terminal does not match the authenticated device'] } })
        continue
      }
      const { outcome, duplicate } = await processSaleEvent(
        event,
        {
          premises: await caller.loadPremises(event.premisesId),
          credentials: await caller.loadCredentials(event.premisesId),
          now: new Date(),
        },
        deps.store,
      )
      results.push({ eventId: event.eventId, outcome, duplicate })
    }
    return { results }
  })
}
