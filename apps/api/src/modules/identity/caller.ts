/**
 * Resolves who is calling from the session cookie (ADR 0004, Step 1.2). The organization,
 * roles and premises come from the database, never from the request body, query or path
 * (non-negotiable 4, AC-01, AC-02).
 */
import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify'
import { fromNodeHeaders } from 'better-auth/node'
import type { AppRole } from '@hola/domain'
import { requiresMfa, type StaffAccess } from '@hola/rules'
import { SESSION_MAX_HOURS, type Auth } from './auth.ts'
import type { AuthAudit } from './audit.ts'
import type { IdentityRepository } from './repository.ts'

export type Caller = {
  organizationId: string
  userId: string
  authUserId: string
  sessionId: string
  name: string
  username: string | null
  access: StaffAccess
  roles: AppRole[]
  mfa: { required: boolean; enabled: boolean }
  /** The login's password was chosen by someone else and must be changed before anything else. */
  passwordChangeRequired: boolean
  sessionExpiresAt: Date
  /** This request's id (a UUID): audit records written for it carry it as their correlation id (Step 1.7). */
  requestId?: string
  /** Set when the request also carries a valid token of an ACTIVE terminal (ADR 0004 §2). */
  terminal?: { id: string; premisesId: string; registerCode: string; label: string }
}

/** Checks a bearer terminal token for this caller (implemented by the terminals module). */
export type TerminalCheck = (
  token: string,
  caller: Caller,
) => Promise<{ terminal: NonNullable<Caller['terminal']> } | { status: number; code: string; message: string }>

declare module 'fastify' {
  interface FastifyRequest {
    caller?: Caller
  }
  interface FastifyContextConfig {
    /** Reachable by a user who still has to enrol in MFA (only "who am I"). */
    allowMfaPending?: boolean
    /** Reachable by a user who still has to replace a password someone else chose (only "who am I"). */
    allowPasswordChangePending?: boolean
    /** Needs a signed-in user AND a verified, active terminal at a premises they may use. */
    requireTerminal?: boolean
  }
}

type SessionPayload = {
  session: { id: string; createdAt: string | Date; expiresAt: string | Date }
  user: { id: string; name: string; username?: string | null; twoFactorEnabled?: boolean | null }
} | null

export const sendError = (reply: FastifyReply, status: number, code: string, message: string) =>
  reply.status(status).send({ error: { code, message } })

/** Better Auth may refresh the session cookie while reading it: pass that on to the browser. */
async function readSession(auth: Auth, req: FastifyRequest, reply: FastifyReply): Promise<SessionPayload> {
  const res = (await auth.api.getSession({ headers: fromNodeHeaders(req.headers), asResponse: true })) as Response
  const cookies = res.headers.getSetCookie()
  if (cookies.length) reply.header('set-cookie', cookies)
  return res.ok ? ((await res.json()) as SessionPayload) : null
}

export function makeAuthenticate(deps: {
  auth: Auth
  repo: IdentityRepository
  audit: AuthAudit
  now?: (() => Date) | undefined
  checkTerminal?: TerminalCheck | undefined
}): preHandlerAsyncHookHandler {
  const now = deps.now ?? (() => new Date())
  return async function authenticate(req, reply) {
    const s = await readSession(deps.auth, req, reply)
    if (!s) return sendError(reply, 401, 'unauthenticated', 'Sign in required')

    const ageMs = now().getTime() - new Date(s.session.createdAt).getTime()
    if (ageMs > SESSION_MAX_HOURS * 3_600_000) {
      await deps.repo.deleteSession(s.session.id)
      deps.audit.record({ action: 'auth.session.expired_absolute', authUserId: s.user.id })
      return sendError(reply, 401, 'session_expired', 'Session expired, sign in again')
    }

    const login = await deps.repo.loginContext(s.user.id)
    if (!login || login.status !== 'Active') {
      await deps.repo.deleteAllSessions(s.user.id)
      deps.audit.record({ action: 'auth.session.revoked_inactive', authUserId: s.user.id, userId: login?.userId, organizationId: login?.organizationId })
      return sendError(reply, 401, 'unauthenticated', 'Sign in required')
    }

    const access = await deps.repo.access(login.organizationId, login.userId)
    const roles = [...new Set(access.assignments.map((a) => a.role))]
    const caller: Caller = {
      organizationId: login.organizationId,
      userId: login.userId,
      authUserId: s.user.id,
      sessionId: s.session.id,
      name: s.user.name,
      username: s.user.username ?? null,
      access,
      roles,
      mfa: { required: requiresMfa(roles), enabled: s.user.twoFactorEnabled === true },
      passwordChangeRequired: login.passwordChangeRequired,
      sessionExpiresAt: new Date(s.session.expiresAt),
      requestId: req.id,
    }
    req.caller = caller

    if (caller.mfa.required && !caller.mfa.enabled && !req.routeOptions.config.allowMfaPending) {
      return sendError(reply, 403, 'mfa_enrolment_required', 'Set up two-step verification before continuing')
    }
    // A password someone else chose (an Owner or GM created the login): change it first (review of Step 1.5 PR A).
    // The change itself is a Better Auth endpoint (/v1/auth/change-password), outside this hook.
    if (login.passwordChangeRequired && !req.routeOptions.config.allowPasswordChangePending) {
      return sendError(reply, 403, 'password_change_required', 'Change your password before continuing')
    }

    const auth = req.headers.authorization
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : null
    if (bearer && deps.checkTerminal) {
      const result = await deps.checkTerminal(bearer, caller)
      if ('status' in result) return sendError(reply, result.status, result.code, result.message)
      caller.terminal = result.terminal
    }
    if (req.routeOptions.config.requireTerminal && !caller.terminal) {
      return sendError(reply, 401, 'terminal_required', 'This needs an enrolled terminal')
    }
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** CSRF defence for cookie-authenticated writes: the browser's Origin must be ours (ADR 0004 §1). */
export function makeOriginGuard(trustedOrigins: ReadonlyArray<string>): preHandlerAsyncHookHandler {
  const allowed = new Set(trustedOrigins)
  return async function originGuard(req, reply) {
    if (SAFE_METHODS.has(req.method)) return
    const origin = req.headers.origin
    if (!origin || !allowed.has(origin)) return sendError(reply, 403, 'origin_not_allowed', 'Request origin not allowed')
  }
}

/** For routes behind authenticate: the caller is always set there. */
export function callerOf(req: FastifyRequest): Caller {
  if (!req.caller) throw new Error('callerOf() used on a route without authenticate')
  return req.caller
}
