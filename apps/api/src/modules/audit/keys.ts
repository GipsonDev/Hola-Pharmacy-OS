/**
 * Keys for the audit chain's HMAC (Step 1.7, decision 1a). The database never holds a key: only its id,
 * a fingerprint, is stored with each record. The current key signs new records; earlier keys still verify
 * the records they signed (rotation). Production must configure AUDIT_HMAC_KEY (server.ts refuses to
 * start without it); development and tests fall back to a fixed, clearly named development key.
 */
import { createHash, createHmac } from 'node:crypto'

export type AuditKey = { id: string; secret: string }
export type AuditKeys = { current: AuditKey; all: ReadonlyMap<string, AuditKey> }

const MIN_SECRET_LENGTH = 32

/** A key from its secret; the id is a fingerprint (it does not reveal the secret). */
export function auditKey(secret: string): AuditKey {
  if (secret.length < MIN_SECRET_LENGTH) throw new Error(`An audit HMAC key needs at least ${MIN_SECRET_LENGTH} characters`)
  return { id: `hmac-${createHash('sha256').update(`hola-audit-key:${secret}`).digest('hex').slice(0, 16)}`, secret }
}

/** The current key, then earlier ones (comma-separated) that still verify old records. */
export function parseAuditKeys(current: string, previous = ''): AuditKeys {
  const cur = auditKey(current)
  const all = new Map<string, AuditKey>([[cur.id, cur]])
  for (const s of previous.split(',').map((x) => x.trim()).filter(Boolean)) {
    const k = auditKey(s)
    all.set(k.id, k)
  }
  return { current: cur, all }
}

/** Development and tests only: production refuses to start without AUDIT_HMAC_KEY. */
export const DEVELOPMENT_AUDIT_KEY = 'development-only audit key: never used in production'

let configured: AuditKeys = parseAuditKeys(DEVELOPMENT_AUDIT_KEY)

export function configureAuditKeys(keys: AuditKeys): void {
  configured = keys
}

export function auditKeys(): AuditKeys {
  return configured
}

/**
 * Keys from the environment: AUDIT_HMAC_KEY (current) and AUDIT_HMAC_PREVIOUS_KEYS. In production the
 * key is required; elsewhere, without it, null (the development key stays in use).
 */
export function loadAuditKeys(production: boolean, env: NodeJS.ProcessEnv = process.env): AuditKeys | null {
  const current = env.AUDIT_HMAC_KEY
  if (!current) {
    if (production) throw new Error('AUDIT_HMAC_KEY is not set: production audit records must be keyed (see .env.example)')
    return null
  }
  if (current === DEVELOPMENT_AUDIT_KEY && production) throw new Error('AUDIT_HMAC_KEY must not be the development key in production')
  return parseAuditKeys(current, env.AUDIT_HMAC_PREVIOUS_KEYS ?? '')
}

export const hmac =(key: AuditKey, data: string) => createHmac('sha256', key.secret).update(data).digest('hex')
