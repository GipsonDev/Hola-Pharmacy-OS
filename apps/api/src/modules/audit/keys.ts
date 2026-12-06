/**
 * Keys for the audit chain's HMAC (Step 1.7, decision 1a). The database never holds a key: only its id,
 * a fingerprint, is stored with each record. The current key signs new records; earlier keys still verify
 * the records they signed (rotation). Production must configure AUDIT_HMAC_KEY (server.ts refuses to
 * start without it); development and tests fall back to a fixed, clearly named development key.
 *
 * Plain SHA-256 records (written before migration 0017) need no secret, so a chain of them could be
 * rewritten by anyone with database access. The verifier refuses them unless legacy records are allowed
 * explicitly (AUDIT_ALLOW_PLAIN_SHA256=true), which production refuses (security review of Step 1.7).
 */
import { createHash, createHmac } from 'node:crypto'

export type AuditKey = { id: string; secret: string }
export type AuditKeys = {
  current: AuditKey
  all: ReadonlyMap<string, AuditKey>
  /** Development databases with records from before 0017 only; never in production. */
  allowPlainSha256: boolean
}

const MIN_SECRET_LENGTH = 32

/** A key from its secret; the id is a fingerprint (it does not reveal the secret). */
export function auditKey(secret: string): AuditKey {
  if (secret.length < MIN_SECRET_LENGTH) throw new Error(`An audit HMAC key needs at least ${MIN_SECRET_LENGTH} characters`)
  return { id: `hmac-${createHash('sha256').update(`hola-audit-key:${secret}`).digest('hex').slice(0, 16)}`, secret }
}

/** The current key, then earlier ones (comma-separated) that still verify old records. */
export function parseAuditKeys(current: string, previous = '', allowPlainSha256 = false): AuditKeys {
  const cur = auditKey(current)
  const all = new Map<string, AuditKey>([[cur.id, cur]])
  for (const s of previous.split(',').map((x) => x.trim()).filter(Boolean)) {
    const k = auditKey(s)
    all.set(k.id, k)
  }
  return { current: cur, all, allowPlainSha256 }
}

/** Development and tests only: production refuses to start without AUDIT_HMAC_KEY, or with this one. */
export const DEVELOPMENT_AUDIT_KEY = 'development-only audit key: never used in production'

/** The development key, refusing plain records: what an app or command uses when given no keys. */
export const developmentAuditKeys = (allowPlainSha256 = false) => parseAuditKeys(DEVELOPMENT_AUDIT_KEY, '', allowPlainSha256)

let configured: AuditKeys = developmentAuditKeys()

/** Set once per process by buildApp or the verify command (each app sets its own: never inherited). */
export function configureAuditKeys(keys: AuditKeys): void {
  configured = keys
}

export function auditKeys(): AuditKeys {
  return configured
}

/**
 * Keys from the environment: AUDIT_HMAC_KEY (current), AUDIT_HMAC_PREVIOUS_KEYS and
 * AUDIT_ALLOW_PLAIN_SHA256. Production requires a key that is not the development key, and refuses
 * plain records; elsewhere the development key is used when none is set.
 */
export function loadAuditKeys(production: boolean, env: NodeJS.ProcessEnv = process.env): AuditKeys {
  const allowPlain = env.AUDIT_ALLOW_PLAIN_SHA256 === 'true'
  if (production && allowPlain) throw new Error('AUDIT_ALLOW_PLAIN_SHA256 is for development databases only: production audit records must all be keyed')
  const current = env.AUDIT_HMAC_KEY
  if (!current) {
    if (production) throw new Error('AUDIT_HMAC_KEY is not set: production audit records must be keyed (see .env.example)')
    return developmentAuditKeys(allowPlain)
  }
  if (current === DEVELOPMENT_AUDIT_KEY && production) throw new Error('AUDIT_HMAC_KEY must not be the development key in production')
  return parseAuditKeys(current, env.AUDIT_HMAC_PREVIOUS_KEYS ?? '', allowPlain)
}

/** Whether these keys sign with the development key (server.ts warns when the database is not local). */
export const usesDevelopmentKey = (keys: AuditKeys) => keys.current.id === auditKey(DEVELOPMENT_AUDIT_KEY).id

export const hmac = (key: AuditKey, data: string) => createHmac('sha256', key.secret).update(data).digest('hex')
