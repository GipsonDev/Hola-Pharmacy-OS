import Fastify, { type FastifyInstance } from 'fastify'
import { healthRoutes } from './modules/health/routes.ts'
import { syncRoutes, type SyncDeps } from './modules/sync/routes.ts'

/**
 * Modular monolith: one Fastify plugin per spec domain under src/modules/<domain>.
 * Each module owns its routes, service and data access; modules talk to each
 * other through exported service functions, never through each other's tables.
 *
 * Planned modules (spec §13.2): identity, organization, premises, people, catalogue,
 * procurement, receiving, inventory, transfers, pos, payments, fiscal, recalls,
 * sync, reports, audit.
 */
export type AppDeps = {
  sync: SyncDeps
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] },
  })

  // Stable, actionable error shape (spec §13.1)
  app.setErrorHandler((error, req, reply) => {
    const e = error as { statusCode?: number; code?: string; message?: string }
    const status = e.statusCode ?? 500
    if (status >= 500) req.log.error(error)
    reply.status(status).send({
      error: {
        code: status >= 500 ? 'internal_error' : (e.code ?? 'bad_request'),
        message: status >= 500 ? 'Internal error' : (e.message ?? 'Bad request'),
      },
    })
  })

  app.register(healthRoutes)
  app.register(syncRoutes, { prefix: '/v1/sync', deps: deps.sync })
  return app
}
