import type { FastifyInstance, FastifyPluginAsync, preHandlerAsyncHookHandler } from 'fastify'
import rateLimit from '@fastify/rate-limit'
import { fromNodeHeaders } from 'better-auth/node'
import { z } from 'zod'
import { drizzleDb, type Sql } from '@hola/db'
import { rolesAtPremises } from '@hola/rules'
import { AUTH_BASE_PATH, createAuth, type Auth, type AuthConfig } from './auth.ts'
import { logAuthAudit, type AuthAudit } from './audit.ts'
import { callerOf, makeAuthenticate, makeOriginGuard, sendError, type TerminalCheck } from './caller.ts'
import { identityRepository, type IdentityRepository } from './repository.ts'
import { IdentityError, recoverOwnerByMfa, unlockUser } from './service.ts'

export type IdentityDeps = {
  /** Postgres client connected as the API's login role (member of hola_app). */
  sql: Sql
  config: AuthConfig
  audit?: AuthAudit
  now?: (() => Date) | undefined
}

export type Identity = {
  auth: Auth
  repo: IdentityRepository
  audit: AuthAudit
  authenticate: preHandlerAsyncHookHandler
  originGuard: preHandlerAsyncHookHandler
  /** Register routes that need a signed-in caller inside this scope. */
  authenticated(app: FastifyInstance, routes: FastifyPluginAsync, prefix: string): void
}

const uuid = z.string().uuid()

export function buildIdentity(app: FastifyInstance, deps: IdentityDeps, extra: { audit?: AuthAudit; checkTerminal?: TerminalCheck } = {}): Identity {
  const repo = identityRepository(deps.sql)
  const audit = extra.audit ?? deps.audit ?? logAuthAudit(app.log)
  const auth = createAuth(deps.config, { db: drizzleDb(deps.sql), repo, audit })
  const authenticate = makeAuthenticate({ auth, repo, audit, now: deps.now, checkTerminal: extra.checkTerminal })
  const originGuard = makeOriginGuard(deps.config.trustedOrigins)
  return {
    auth,
    repo,
    audit,
    authenticate,
    originGuard,
    authenticated(parent, routes, prefix) {
      parent.register(async (scope) => {
        scope.addHook('preHandler', originGuard)
        scope.addHook('preHandler', authenticate)
        await scope.register(routes, { prefix })
      })
    },
  }
}

const serviceError = (reply: Parameters<preHandlerAsyncHookHandler>[1], e: unknown) => {
  if (e instanceof IdentityError) return sendError(reply, e.status, e.code, e.message)
  throw e
}

export function registerIdentity(app: FastifyInstance, identity: Identity, deps: { breachedPasswordCheck: boolean }) {
  const serviceDeps = { auth: identity.auth, repo: identity.repo, audit: identity.audit, breachedPasswordCheck: deps.breachedPasswordCheck }

  // Better Auth: sign-in, sign-out, session, two-factor (per its Fastify guide).
  app.route({
    method: ['GET', 'POST'],
    url: `${AUTH_BASE_PATH}/*`,
    async handler(request, reply) {
      const url = new URL(request.url, `http://${request.headers.host}`)
      // Better Auth rate-limits by x-forwarded-for. Never pass the client's own value (spoofable, or
      // absent so everyone shares one bucket): use the address Fastify resolved, which honours
      // the configured trustProxy hops only.
      const headers = fromNodeHeaders(request.headers)
      for (const h of ['x-forwarded-for', 'x-real-ip', 'forwarded', 'cf-connecting-ip', 'x-client-ip']) headers.delete(h)
      headers.set('x-forwarded-for', request.ip)
      const res = await identity.auth.handler(
        new Request(url.toString(), {
          method: request.method,
          headers,
          ...(request.body !== undefined && request.body !== null ? { body: JSON.stringify(request.body) } : {}),
        }),
      )
      reply.status(res.status)
      const cookies = res.headers.getSetCookie()
      res.headers.forEach((value, key) => {
        if (key !== 'set-cookie') reply.header(key, value)
      })
      if (cookies.length) reply.header('set-cookie', cookies)
      return reply.send(res.body ? await res.text() : null)
    },
  })

  // Owner MFA recovery: public, so rate-limited per IP on top of the two-factor lockout.
  app.register(async (scope) => {
    await scope.register(rateLimit, { global: false })
    scope.post(
      '/v1/auth-recovery/owner-unlock',
      { preHandler: identity.originGuard, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
      async (req, reply) => {
        const body = z.object({ identifier: z.string().min(3).max(254), code: z.string().min(6).max(40) }).safeParse(req.body)
        if (!body.success) return sendError(reply, 400, 'invalid_body', 'Expected { identifier, code }')
        try {
          await recoverOwnerByMfa(serviceDeps, body.data)
          return { unlocked: true }
        } catch (e) {
          return serviceError(reply, e)
        }
      },
    )
  })

  identity.authenticated(
    app,
    async (me) => {
      me.get('/', { config: { allowMfaPending: true, allowPasswordChangePending: true } }, async (req) => {
        const c = callerOf(req)
        return {
          user: { id: c.userId, name: c.name, username: c.username },
          organizationId: c.organizationId,
          roles: c.roles,
          assignments: c.access.assignments,
          mfa: c.mfa,
          passwordChangeRequired: c.passwordChangeRequired,
          sessionExpiresAt: c.sessionExpiresAt.toISOString(),
        }
      })

      // What the caller may do at one premises. 404 for premises outside the
      // organization (row-level security), 403 outside the caller's assignments (AC-02).
      me.get('/premises/:premisesId', async (req, reply) => {
        const c = callerOf(req)
        const id = uuid.safeParse((req.params as { premisesId: string }).premisesId)
        if (!id.success) return sendError(reply, 404, 'not_found', 'Premises not found')
        const premises = await identity.repo.premises(c.organizationId, id.data)
        if (!premises) return sendError(reply, 404, 'not_found', 'Premises not found')
        const roles = rolesAtPremises(c.access, premises.id)
        if (roles.length === 0) return sendError(reply, 403, 'premises_not_permitted', 'You are not assigned to this premises')
        return { premises, roles }
      })
    },
    '/v1/me',
  )

  identity.authenticated(
    app,
    async (admin) => {
      admin.post('/users/:userId/unlock', async (req, reply) => {
        const c = callerOf(req)
        const id = uuid.safeParse((req.params as { userId: string }).userId)
        const body = z.object({ reason: z.string().trim().min(3).max(200) }).safeParse(req.body)
        if (!id.success) return sendError(reply, 404, 'user_not_found', 'User not found')
        if (!body.success) return sendError(reply, 400, 'reason_required', 'Give a reason for unlocking (3–200 characters)')
        try {
          return { unlocked: true, ...(await unlockUser(serviceDeps, c, id.data, body.data.reason)) }
        } catch (e) {
          return serviceError(reply, e)
        }
      })
    },
    '/v1/identity',
  )
}
