import type { FastifyInstance, FastifyReply } from 'fastify'
import rateLimit from '@fastify/rate-limit'
import { z } from 'zod'
import type { Sql } from '@hola/db'
import type { AuthAudit } from '../identity/audit.ts'
import { callerOf, sendError } from '../identity/caller.ts'
import type { Identity } from '../identity/routes.ts'
import { terminalsRepository } from './repository.ts'
import { enrolTerminal, issueChallenge, issueToken, makeTerminalResolver, registerTerminal, revokeTerminal, TerminalError } from './service.ts'
import type { TerminalKeys } from './tokens.ts'

export type TerminalsDeps = { keys: TerminalKeys }

const uuid = z.string().uuid()

const fail = (reply: FastifyReply, e: unknown) => {
  if (e instanceof TerminalError) return sendError(reply, e.status, e.code, e.message)
  throw e
}

export function buildTerminals(deps: { sql: Sql; audit: AuthAudit; keys: TerminalKeys }) {
  const serviceDeps = { repo: terminalsRepository(deps.sql), audit: deps.audit, keys: deps.keys }
  return { serviceDeps, checkTerminal: makeTerminalResolver(serviceDeps) }
}

export function registerTerminalRoutes(app: FastifyInstance, identity: Identity, serviceDeps: ReturnType<typeof buildTerminals>['serviceDeps']) {
  // Device-facing, no user session: rate-limited per address on top of single-use codes and challenges.
  app.register(async (scope) => {
    await scope.register(rateLimit, { global: false })
    const limited = { preHandler: identity.originGuard, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }

    scope.post('/v1/terminals/enrol', limited, async (req, reply) => {
      const body = z.object({ code: z.string().min(10).max(20), publicKey: z.unknown() }).safeParse(req.body)
      if (!body.success) return sendError(reply, 400, 'invalid_body', 'Expected { code, publicKey }')
      try {
        return await enrolTerminal(serviceDeps, body.data)
      } catch (e) {
        return fail(reply, e)
      }
    })

    scope.post('/v1/terminals/challenge', limited, async (req, reply) => {
      const body = z.object({ terminalId: uuid }).safeParse(req.body)
      if (!body.success) return sendError(reply, 400, 'invalid_body', 'Expected { terminalId }')
      try {
        return await issueChallenge(serviceDeps, body.data.terminalId)
      } catch (e) {
        return fail(reply, e)
      }
    })

    scope.post('/v1/terminals/token', limited, async (req, reply) => {
      const body = z.object({ terminalId: uuid, challengeId: uuid, signature: z.string().min(80).max(100) }).safeParse(req.body)
      if (!body.success) return sendError(reply, 400, 'invalid_body', 'Expected { terminalId, challengeId, signature }')
      try {
        const { token, expiresAt } = await issueToken(serviceDeps, body.data)
        return { token, expiresAt: expiresAt.toISOString() }
      } catch (e) {
        return fail(reply, e)
      }
    })
  })

  // Back office (Owner / General Manager) and the counter (user + terminal).
  identity.authenticated(
    app,
    async (t) => {
      t.post('/', async (req, reply) => {
        const body = z
          .object({ premisesId: uuid, registerCode: z.string().regex(/^[A-Za-z0-9-]{1,20}$/), label: z.string().trim().min(1).max(80) })
          .safeParse(req.body)
        if (!body.success) return sendError(reply, 400, 'invalid_body', 'Expected { premisesId, registerCode, label }')
        try {
          const r = await registerTerminal(serviceDeps, callerOf(req), body.data)
          return reply.status(201).send({ ...r, expiresAt: r.expiresAt.toISOString() })
        } catch (e) {
          return fail(reply, e)
        }
      })

      t.post('/:terminalId/revoke', async (req, reply) => {
        const id = uuid.safeParse((req.params as { terminalId: string }).terminalId)
        const body = z.object({ reason: z.string().trim().min(3).max(200) }).safeParse(req.body)
        if (!id.success) return sendError(reply, 404, 'terminal_not_found', 'Terminal not found')
        if (!body.success) return sendError(reply, 400, 'reason_required', 'Give a reason for revoking (3–200 characters)')
        try {
          return await revokeTerminal(serviceDeps, callerOf(req), id.data, body.data.reason)
        } catch (e) {
          return fail(reply, e)
        }
      })

      // The counter's "who and where am I": proves both the user's session and the terminal.
      t.get('/current', { config: { requireTerminal: true } }, async (req) => {
        const c = callerOf(req)
        return { terminal: c.terminal, user: { id: c.userId, name: c.name }, organizationId: c.organizationId }
      })
    },
    '/v1/terminals',
  )
}
