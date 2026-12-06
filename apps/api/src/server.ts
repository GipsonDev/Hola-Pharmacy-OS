import { fileURLToPath } from 'node:url'
import { createDb } from '@hola/db'
import { buildApp } from './app.ts'
import { postgresSyncStore } from './modules/sync/repository.ts'
import { syncCallerFromRequest } from './modules/sync/caller.ts'
import { parseTerminalKeys } from './modules/terminals/tokens.ts'
import { localDocumentStore } from './modules/documents/store.ts'
import { loadAuditKeys, usesDevelopmentKey } from './modules/audit/keys.ts'

try {
  process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url))) // local development
} catch {
  // no .env file: use the environment as given
}

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set (see .env.example)`)
  return value
}

const production = process.env.NODE_ENV === 'production'
// The API connects as its own login role (pnpm db:roles), never as the migration owner.
const { client } = createDb(required('API_DATABASE_URL'), { max: 10 })

const trustProxy = Number(process.env.TRUST_PROXY ?? 0)
if (!Number.isInteger(trustProxy) || trustProxy < 0) throw new Error('TRUST_PROXY must be the number of reverse proxies in front of the API (0 if none)')

// Credential evidence: a folder. Development defaults to var/documents. Production must name it
// explicitly (a persistent, backed-up volume) until the S3-compatible store exists (Phase 6, backlog);
// a production start without DOCUMENTS_DIR is refused.
const documentsDir = process.env.DOCUMENTS_DIR || (production ? null : fileURLToPath(new URL('../../../var/documents', import.meta.url)))
if (!documentsDir) throw new Error('DOCUMENTS_DIR is not set: production evidence storage must be configured explicitly (see .env.example)')

// The audit chain's HMAC key (Step 1.7): the database never holds it. Production must set it; earlier keys
// stay in AUDIT_HMAC_PREVIOUS_KEYS (comma-separated) so the records they signed still verify.
const auditKeys = loadAuditKeys(production)

const app = buildApp({
  trustProxy,
  auditKeys,
  documents: localDocumentStore(documentsDir),
  // Terminal token keys "kid:base64url-secret,…": the first signs, all verify (rotation, ADR 0004).
  terminals: { keys: parseTerminalKeys(required('TERMINAL_JWT_KEYS')) },
  // Offline sync: Postgres store, caller = signed-in user + active terminal (Step 1.3).
  sync: { store: postgresSyncStore(client), authenticate: syncCallerFromRequest(client), requireTerminal: true },
  identity: {
    sql: client,
    config: {
      secret: required('BETTER_AUTH_SECRET'),
      baseURL: process.env.BETTER_AUTH_URL ?? `http://localhost:${process.env.API_PORT ?? 3001}`,
      trustedOrigins: (process.env.AUTH_TRUSTED_ORIGINS ?? 'http://localhost:5173,http://localhost:5174')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
      rateLimit: process.env.AUTH_RATE_LIMIT !== 'off',
      breachedPasswordCheck: production || process.env.AUTH_BREACHED_PASSWORD_CHECK === 'on',
    },
  },
})

// NODE_ENV alone decides production: say so loudly when the public development key signs records for a
// database that is not on this machine (security review of Step 1.7).
const dbHost = new URL(required('API_DATABASE_URL')).hostname
if (usesDevelopmentKey(auditKeys) && !['localhost', '127.0.0.1', '::1', '[::1]'].includes(dbHost))
  app.log.warn({ dbHost }, 'Audit records are signed with the DEVELOPMENT key against a non-local database: set AUDIT_HMAC_KEY (and NODE_ENV=production in production)')

app.addHook('onClose', async () => client.end())
const port = Number(process.env.API_PORT ?? 3001)
await app.listen({ port, host: '0.0.0.0' })
