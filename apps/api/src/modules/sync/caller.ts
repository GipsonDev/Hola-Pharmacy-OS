import type { FastifyRequest } from 'fastify'
import type { Sql } from '@hola/db'
import { syncLoaders } from './repository.ts'
import type { SyncCaller } from './routes.ts'

/**
 * The sync caller from the identity caller hook (Step 1.2): a signed-in user AND an active
 * terminal at a premises they may use. Everything comes from the session and the terminal
 * token, never from the request body.
 */
export function syncCallerFromRequest(sql: Sql) {
  const loaders = syncLoaders(sql)
  return async (_headers: unknown, req: FastifyRequest): Promise<SyncCaller | null> => {
    const c = req.caller
    if (!c?.terminal) return null
    const org = c.organizationId
    return {
      organizationId: org,
      userId: c.userId,
      terminalId: c.terminal.id,
      terminalPremisesId: c.terminal.premisesId,
      terminalEnrolledAt: await loaders.terminalEnrolledAt(org, c.terminal.id),
      loadPremises: (premisesId) => loaders.premises(org, premisesId),
      loadCredentials: (premisesId) => loaders.credentials(org, premisesId),
      loadActor: (actorUserId, occurredAt) => loaders.actor(org, actorUserId, occurredAt),
    }
  }
}
