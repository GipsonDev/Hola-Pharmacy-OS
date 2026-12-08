/**
 * Authentication events (ADR 0004 §1 "Audit"). Until the hash-chained audit service
 * (Phase 1 Step 1.7) exists, they go to the structured log. Never put passwords, codes,
 * tokens, cookies or secrets in an event.
 */
import type { FastifyBaseLogger } from 'fastify'

export type AuthAuditAction =
  | 'auth.sign_in.success'
  | 'auth.sign_in.mfa_pending'
  | 'auth.sign_in.failure'
  | 'auth.sign_in.refused_locked'
  | 'auth.sign_in.refused_inactive'
  | 'auth.lockout'
  | 'auth.mfa.failure'
  | 'auth.session.ended'
  | 'auth.session.expired_absolute'
  | 'auth.session.revoked_inactive'
  | 'auth.unlock'
  | 'auth.unlock.mfa_recovery'
  | 'auth.unlock.mfa_recovery_failure'
  | 'auth.login.created'
  | 'auth.password.changed'
  | 'terminal.registered'
  | 'terminal.enrolled'
  | 'terminal.revoked'

export type AuthAuditEvent = {
  action: AuthAuditAction
  authUserId?: string | undefined
  userId?: string | undefined
  organizationId?: string | undefined
  actorUserId?: string | undefined
  reason?: string | undefined
  detail?: Record<string, string | number | boolean>
}

export type AuthAudit = { record(event: AuthAuditEvent): void }

export function logAuthAudit(log: FastifyBaseLogger): AuthAudit {
  return { record: (event) => log.info({ audit: event }, event.action) }
}
