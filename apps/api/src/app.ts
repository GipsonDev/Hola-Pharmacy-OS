import { randomUUID } from 'node:crypto'
import Fastify, { type FastifyInstance } from 'fastify'
import { healthRoutes } from './modules/health/routes.ts'
import { syncRoutes, type SyncDeps } from './modules/sync/routes.ts'
import { buildIdentity, registerIdentity, type Identity, type IdentityDeps } from './modules/identity/routes.ts'
import { logAuthAudit } from './modules/identity/audit.ts'
import { buildTerminals, registerTerminalRoutes, type TerminalsDeps } from './modules/terminals/routes.ts'
import { organizationRoutes } from './modules/organization/routes.ts'
import { peopleRoutes } from './modules/people/routes.ts'
import { credentialsRoutes } from './modules/credentials/routes.ts'
import type { DocumentStore } from './modules/documents/store.ts'
import { auditRoutes } from './modules/audit/routes.ts'
import { catalogueRoutes } from './modules/catalogue/routes.ts'
import { inventoryRoutes } from './modules/inventory/routes.ts'
import { configureAuditKeys, developmentAuditKeys, type AuditKeys } from './modules/audit/keys.ts'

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
  /** Sign-in and the caller hook (ADR 0004). Optional only so unit tests can run without a database. */
  identity?: IdentityDeps
  /** POS terminal enrolment and tokens (ADR 0004 §2). Needs identity. */
  terminals?: TerminalsDeps
  /** Where uploaded evidence is kept (Step 1.5 PR B). Credentials routes are served only with it. Needs identity. */
  documents?: DocumentStore
  /**
   * Keys for the audit chain's HMAC (Step 1.7). Without them the development key is used: server.ts
   * refuses to start in production without AUDIT_HMAC_KEY.
   */
  auditKeys?: AuditKeys
  /**
   * How many reverse proxies to trust for the client address (Fastify trustProxy). Leave unset
   * when the API is reached directly; set to the exact hop count behind a proxy. Rate limits key
   * on this address, so trusting too many hops lets clients spoof it.
   */
  trustProxy?: number
}

declare module 'fastify' {
  interface FastifyInstance {
    identity: Identity | null
  }
}

export function buildApp(deps: AppDeps): FastifyInstance {
  // Every app sets its own keys: one built without keys never inherits another's (security review of Step 1.7).
  configureAuditKeys(deps.auditKeys ?? developmentAuditKeys())
  const hops = deps.trustProxy ?? 0
  const app = Fastify({
    // Trust exactly `hops` proxies (0: use the socket address). Never `true`: that trusts any client header.
    trustProxy: (_address: string, hop: number) => hop < hops,
    // A UUID per request (never taken from a client header): audit records carry it as their correlation id.
    genReqId: () => randomUUID(),
    logger: { level: process.env.LOG_LEVEL ?? 'info', redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'] },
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

  if (deps.identity) {
    const audit = deps.identity.audit ?? logAuthAudit(app.log)
    const terminals = deps.terminals ? buildTerminals({ sql: deps.identity.sql, audit, keys: deps.terminals.keys }) : null
    const identity = buildIdentity(app, deps.identity, { audit, ...(terminals ? { checkTerminal: terminals.checkTerminal } : {}) })
    app.decorate('identity', identity)
    registerIdentity(app, identity, { breachedPasswordCheck: deps.identity.config.breachedPasswordCheck })
    if (terminals) registerTerminalRoutes(app, identity, terminals.serviceDeps)
    // Organization structure (Step 1.4): signed in, MFA where the role requires it.
    // Activation (Step 1.6) adds licence evidence routes when a document store is given.
    identity.authenticated(
      app,
      organizationRoutes(deps.identity.sql, deps.documents ? { store: deps.documents, identity } : undefined),
      '/v1/organization',
    )
    // Users, logins and role assignments (Step 1.5).
    identity.authenticated(
      app,
      peopleRoutes({ sql: deps.identity.sql, identity, breachedPasswordCheck: deps.identity.config.breachedPasswordCheck }),
      '/v1/people',
    )
    // The audit log: reading, export, verification and checkpoints (Step 1.7).
    identity.authenticated(app, auditRoutes(deps.identity.sql), '/v1/audit')
    // The master catalogue: products and packs (Step 2.1).
    identity.authenticated(app, catalogueRoutes({ sql: deps.identity.sql }), '/v1/catalogue')
    identity.authenticated(app, inventoryRoutes({ sql: deps.identity.sql }), '/v1/inventory')
    // Professional credentials and their evidence (Step 1.5 PR B).
    if (deps.documents)
      identity.authenticated(app, credentialsRoutes({ sql: deps.identity.sql, store: deps.documents, identity }), '/v1/credentials')
    // Offline sync needs a signed-in user AND an active terminal (Step 1.3).
    if (deps.sync.requireTerminal) identity.authenticated(app, async (s) => s.register(syncRoutes, { deps: deps.sync }), '/v1/sync')
    else app.register(syncRoutes, { prefix: '/v1/sync', deps: deps.sync })
  } else {
    app.decorate('identity', null)
    if (deps.sync.requireTerminal) throw new Error('sync.requireTerminal needs the identity module')
    app.register(syncRoutes, { prefix: '/v1/sync', deps: deps.sync })
  }
  return app
}
