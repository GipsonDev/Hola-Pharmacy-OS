/**
 * Better Auth's tables in the `auth` schema (migration 0002_auth.sql is the source of
 * truth). Passed to Better Auth's Drizzle adapter, so property names follow Better
 * Auth's model fields. Ids are uuid and timestamps timestamptz, unlike Better Auth's
 * generated defaults (text, timestamp without time zone).
 */
import { bigint, boolean, integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const auth = pgSchema('auth')
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const user = auth.table('user', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  image: text('image'),
  createdAt: ts('created_at').defaultNow().notNull(),
  updatedAt: ts('updated_at').defaultNow().notNull(),
  username: text('username').unique(),
  displayUsername: text('display_username'),
  twoFactorEnabled: boolean('two_factor_enabled').default(false),
})

export const session = auth.table('session', {
  id: uuid('id').primaryKey(),
  expiresAt: ts('expires_at').notNull(),
  token: text('token').notNull().unique(),
  createdAt: ts('created_at').defaultNow().notNull(),
  updatedAt: ts('updated_at').notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: uuid('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
})

export const account = auth.table('account', {
  id: uuid('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: uuid('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: ts('access_token_expires_at'),
  refreshTokenExpiresAt: ts('refresh_token_expires_at'),
  scope: text('scope'),
  password: text('password'),
  createdAt: ts('created_at').defaultNow().notNull(),
  updatedAt: ts('updated_at').notNull(),
})

export const verification = auth.table('verification', {
  id: uuid('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: ts('expires_at').notNull(),
  createdAt: ts('created_at').defaultNow().notNull(),
  updatedAt: ts('updated_at').defaultNow().notNull(),
})

export const twoFactor = auth.table('two_factor', {
  id: uuid('id').primaryKey(),
  secret: text('secret').notNull(),
  backupCodes: text('backup_codes').notNull(),
  userId: uuid('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  verified: boolean('verified').default(true),
  failedVerificationCount: integer('failed_verification_count').default(0),
  lockedUntil: ts('locked_until'),
})

export const rateLimit = auth.table('rate_limit', {
  id: uuid('id').primaryKey(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
})

/** Ours, not Better Auth's: password lockout (ADR 0004). */
export const loginFailure = auth.table('login_failure', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  failedCount: integer('failed_count').notNull().default(0),
  lockedUntil: ts('locked_until'),
  lastFailedAt: ts('last_failed_at').notNull().defaultNow(),
})

/** Ours: Owner MFA recovery attempts, separate from Better Auth's two-factor lock (ADR 0004). */
export const mfaRecoveryFailure = auth.table('mfa_recovery_failure', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  failedCount: integer('failed_count').notNull().default(0),
  lockedUntil: ts('locked_until'),
  lastFailedAt: ts('last_failed_at').notNull().defaultNow(),
})

/** Ours: Owner break-glass log, written only by `pnpm db:break-glass` (the API role has no access). */
export const breakGlassLog = auth.table('break_glass_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  targetAuthUserId: uuid('target_auth_user_id').notNull(),
  userId: uuid('user_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  reason: text('reason').notNull(),
  databaseRole: text('database_role').notNull(),
  operator: text('operator').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
})

/** Ours: one-time challenges for terminal sign-in (migration 0003). */
export const terminalChallenge = auth.table('terminal_challenge', {
  id: uuid('id').primaryKey().defaultRandom(),
  terminalId: uuid('terminal_id').notNull(),
  nonce: text('nonce').notNull(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
})
