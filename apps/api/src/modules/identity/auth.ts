/**
 * Better Auth for people (ADR 0004 §1). Terminals and offline grants are ours (PR C, Phase 5).
 */
import { betterAuth } from 'better-auth'
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api'
import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { username } from 'better-auth/plugins/username'
import { twoFactor } from 'better-auth/plugins/two-factor'
import { haveIBeenPwned } from 'better-auth/plugins/haveibeenpwned'
import { hash, verify } from '@node-rs/argon2'
import { authSchema, type Db } from '@hola/db'
import { uuidv7 } from '@hola/domain'
import type { AuthAudit } from './audit.ts'
import { LOCKOUT_THRESHOLD, type IdentityRepository } from './repository.ts'

export type AuthConfig = {
  /** At least 32 characters; from BETTER_AUTH_SECRET, never committed. */
  secret: string
  /** The API's public origin, e.g. http://localhost:3001 */
  baseURL: string
  /** Back office and POS origins allowed to call auth endpoints with cookies. */
  trustedOrigins: string[]
  rateLimit: boolean
  breachedPasswordCheck: boolean
}

export const AUTH_BASE_PATH = '/v1/auth'
export const SESSION_IDLE_SECONDS = 60 * 60
export const SESSION_MAX_HOURS = 12
export const MIN_PASSWORD_LENGTH = 10
/** Staff numbers: letters, digits and hyphens, 3–30 characters (e.g. mlg-0042), unique per organization. */
export const STAFF_NUMBER_PATTERN = /^[a-z0-9][a-z0-9-]{2,29}$/i
/**
 * Stored login: "<organization login code>.<staff number>" (e.g. hola.mlg-0042), so staff numbers
 * only need to be unique within an organization (ADR 0004, decided 2 Dec 2026).
 */
export const LOGIN_PATTERN = /^[a-z0-9]{2,12}\.[a-z0-9][a-z0-9-]{2,29}$/i
export const loginFor = (organizationLoginCode: string, staffNumber: string) => `${organizationLoginCode}.${staffNumber}`.toLowerCase()

const SIGN_IN_PATHS = new Set(['/sign-in/username', '/sign-in/email'])
const MFA_VERIFY_PATHS = new Set(['/two-factor/verify-totp', '/two-factor/verify-backup-code'])
/**
 * The only Better Auth endpoints we expose. Everything else (sign-up, username availability,
 * profile and username changes, MFA disable, session listing, password reset by email…)
 * answers 404 (ADR 0004, review of Step 1.2).
 */
/**
 * Endpoints behind a session that also check the password: their wrong-password attempts count
 * towards the same account lockout as sign-in (review of Step 1.2, N3).
 */
const PASSWORD_CHECK_PATHS = new Set(['/change-password', '/two-factor/enable'])
/** Marks a request whose attempt the before hook reserved (the after hook gets the same context). */
const RESERVED = Symbol('hola.lockoutAttemptReserved')
// Not exposed: '/two-factor/get-totp-uri' and '/two-factor/generate-backup-codes' hand out the
// TOTP secret or new codes to anyone with an open session and the password. The URI and the
// backup codes are given once, at enrolment ('/two-factor/enable').
const ALLOWED_PATHS = new Set([...SIGN_IN_PATHS, ...MFA_VERIFY_PATHS, ...PASSWORD_CHECK_PATHS, '/sign-out', '/get-session', '/ok', '/error'])
/** Paths that carry no session, or must work whatever the session state is. */
const NO_SESSION_POLICY = new Set([...SIGN_IN_PATHS, '/sign-out', '/ok', '/error'])

/** The exact error Better Auth gives for a wrong password, so a refusal reveals nothing more. */
const genericSignInError = (path: string) =>
  path === '/sign-in/email'
    ? APIError.from('UNAUTHORIZED', { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' })
    : APIError.from('UNAUTHORIZED', { code: 'INVALID_USERNAME_OR_PASSWORD', message: 'Invalid username or password' })

const signInIdentifier = (path: string, body: unknown) => {
  const b = (body ?? {}) as { username?: unknown; email?: unknown }
  return path === '/sign-in/username'
    ? { username: typeof b.username === 'string' ? b.username : undefined }
    : { email: typeof b.email === 'string' ? b.email : undefined }
}

const isApiError = (value: unknown): value is APIError => value instanceof Error && value.name === 'APIError'

export function createAuth(config: AuthConfig, deps: { db: Db; repo: IdentityRepository; audit: AuthAudit }) {
  if (config.secret.length < 32) throw new Error('BETTER_AUTH_SECRET must be at least 32 characters')
  const { repo, audit } = deps
  const argon2id = (password: string) => hash(password, { algorithm: 2 /* Argon2id */ })
  // Refusing a locked or suspended account must cost as much as checking a wrong password.
  const dummyHash = argon2id('dummy password that matches nothing')
  const burnPasswordCheck = async (body: unknown) => {
    const password = (body as { password?: unknown } | undefined)?.password
    await verify(await dummyHash, typeof password === 'string' ? password : 'x').catch(() => false)
  }

  return betterAuth({
    appName: 'Hola Pharmacy OS',
    baseURL: config.baseURL,
    basePath: AUTH_BASE_PATH,
    secret: config.secret,
    trustedOrigins: config.trustedOrigins,
    telemetry: { enabled: false },
    database: drizzleAdapter(deps.db, { provider: 'pg', schema: { ...authSchema } }),
    emailAndPassword: {
      enabled: true,
      // Staff logins are created by an Owner/GM through createStaffLogin(), never by sign-up.
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      password: {
        hash: argon2id,
        verify: ({ hash: stored, password }) => verify(stored, password),
      },
    },
    session: {
      expiresIn: SESSION_IDLE_SECONDS, // ends after 1 hour idle…
      updateAge: 5 * 60, // …sliding: refreshed at most every 5 minutes of use
      cookieCache: { enabled: false }, // revocation must take effect on the next request
    },
    rateLimit: { enabled: config.rateLimit, storage: 'database', modelName: 'rateLimit' },
    advanced: {
      cookiePrefix: 'hola',
      database: { generateId: () => uuidv7() },
      defaultCookieAttributes: { httpOnly: true, secure: true, sameSite: 'strict' },
      // The Fastify route sets x-forwarded-for from the connection (routes.ts); never from the client.
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
    },
    databaseHooks: {
      session: {
        delete: {
          after: async (session) => {
            audit.record({ action: 'auth.session.ended', authUserId: String(session.userId) })
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (!ALLOWED_PATHS.has(ctx.path)) throw APIError.from('NOT_FOUND', { code: 'NOT_FOUND', message: 'Not found' })

        // "Trust this device" would let a browser skip TOTP for 30 days (R1): never.
        if (MFA_VERIFY_PATHS.has(ctx.path) && (ctx.body as { trustDevice?: unknown } | undefined)?.trustDevice)
          throw APIError.from('BAD_REQUEST', { code: 'TRUST_DEVICE_NOT_ALLOWED', message: 'Trusted devices are not allowed' })

        if (SIGN_IN_PATHS.has(ctx.path)) {
          const target = await repo.findAuthUser(signInIdentifier(ctx.path, ctx.body))
          if (!target) return // unknown user: Better Auth answers with the same generic error, after a dummy hash
          const login = await repo.loginContext(target.id)
          if (!login || login.status !== 'Active') {
            await burnPasswordCheck(ctx.body)
            audit.record({ action: 'auth.sign_in.refused_inactive', authUserId: target.id, userId: login?.userId, organizationId: login?.organizationId })
            throw genericSignInError(ctx.path)
          }
          // Count the attempt before the password is checked, so parallel guesses cannot race the lockout.
          if ((await repo.reserveAttempt(target.id)) === null) {
            await burnPasswordCheck(ctx.body)
            audit.record({ action: 'auth.sign_in.refused_locked', authUserId: target.id })
            throw genericSignInError(ctx.path)
          }
          return
        }

        // Same session policy as the caller hook: suspended users and sessions past 12 hours stop here too.
        if (NO_SESSION_POLICY.has(ctx.path)) return
        const current = await getSessionFromCtx(ctx)
        if (!current) return
        const tooOld = Date.now() - new Date(current.session.createdAt).getTime() > SESSION_MAX_HOURS * 3_600_000
        const login = tooOld ? null : await repo.loginContext(current.user.id)
        if (tooOld || !login || login.status !== 'Active') {
          if (tooOld) await repo.deleteSession(current.session.id)
          else await repo.deleteAllSessions(current.user.id)
          audit.record({ action: tooOld ? 'auth.session.expired_absolute' : 'auth.session.revoked_inactive', authUserId: current.user.id })
          throw APIError.from('UNAUTHORIZED', { code: 'UNAUTHORIZED', message: 'Sign in required' })
        }
        if (PASSWORD_CHECK_PATHS.has(ctx.path)) {
          // A required change (a password someone else chose) must really change it (review of Step 1.5 PR A).
          const b = (ctx.body ?? {}) as { currentPassword?: unknown; newPassword?: unknown }
          if (ctx.path === '/change-password' && typeof b.newPassword === 'string' && b.newPassword === b.currentPassword)
            throw APIError.from('BAD_REQUEST', { code: 'PASSWORD_UNCHANGED', message: 'Choose a new password, different from the current one' })
          if ((await repo.reserveAttempt(current.user.id)) === null) {
            await burnPasswordCheck(ctx.body)
            audit.record({ action: 'auth.sign_in.refused_locked', authUserId: current.user.id, detail: { path: ctx.path } })
            throw APIError.from('BAD_REQUEST', { code: 'INVALID_PASSWORD', message: 'Invalid password' }) // same answer as a wrong password
          }
          ;(ctx.context as Record<symbol, unknown>)[RESERVED] = true // only a reserved attempt may be released
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const returned = ctx.context.returned
        if (SIGN_IN_PATHS.has(ctx.path)) {
          const target = await repo.findAuthUser(signInIdentifier(ctx.path, ctx.body))
          if (!target) return
          if (isApiError(returned)) {
            if (returned.status !== 'UNAUTHORIZED') return
            audit.record({ action: 'auth.sign_in.failure', authUserId: target.id })
            const state = await repo.failureState(target.id)
            if (state && state.locked && state.count === LOCKOUT_THRESHOLD) audit.record({ action: 'auth.lockout', authUserId: target.id })
            return
          }
          await repo.clearFailures(target.id) // the password was right
          // MFA users always get the second-factor step (trust-device is refused above), so the flag
          // is reliable; the two-factor plugin sets its response after this hook runs.
          audit.record({ action: target.twoFactorEnabled ? 'auth.sign_in.mfa_pending' : 'auth.sign_in.success', authUserId: target.id })
          return
        }
        if (PASSWORD_CHECK_PATHS.has(ctx.path)) {
          const current = await getSessionFromCtx(ctx).catch(() => null)
          // With revokeOtherSessions Better Auth replaces the session: the new one names the user.
          const fresh = ctx.context.newSession
          const userId = current?.user.id ?? (fresh ? String(fresh.user.id) : null)
          if (!userId) return
          if (isApiError(returned)) {
            if (returned.body?.code !== 'INVALID_PASSWORD') {
              // Rejected before the current password was checked (new password too short or breached,
              // MFA already enabled…): this attempt must not count towards the lockout.
              if ((ctx.context as Record<symbol, unknown>)[RESERVED]) await repo.releaseAttempt(userId)
              return
            }
            audit.record({ action: 'auth.sign_in.failure', authUserId: userId, detail: { path: ctx.path } })
            const state = await repo.failureState(userId)
            if (state && state.locked && state.count === LOCKOUT_THRESHOLD) audit.record({ action: 'auth.lockout', authUserId: userId })
          } else {
            await repo.clearFailures(userId) // the password was right
            if (ctx.path === '/change-password') {
              // The holder chose their own password: clear the requirement, and sign out every other
              // session, so whoever knew the old password is out too.
              await repo.clearPasswordChange(userId)
              const keep = fresh ? String(fresh.session.id) : current?.session.id
              if (keep) await repo.deleteOtherSessions(userId, keep)
              audit.record({ action: 'auth.password.changed', authUserId: userId })
            }
          }
          return
        }
        if (MFA_VERIFY_PATHS.has(ctx.path)) {
          if (isApiError(returned)) audit.record({ action: 'auth.mfa.failure', detail: { code: String(returned.body?.code ?? returned.status) } })
          else if (ctx.context.newSession)
            audit.record({ action: 'auth.sign_in.success', authUserId: String(ctx.context.newSession.user.id), detail: { mfa: true } })
        }
      }),
    },
    plugins: [
      username({ minUsernameLength: 6, maxUsernameLength: 43, usernameValidator: (u) => LOGIN_PATTERN.test(u), immutableUsername: true }),
      twoFactor({ issuer: 'Hola Pharmacy OS' }),
      ...(config.breachedPasswordCheck ? [haveIBeenPwned()] : []),
    ],
  })
}

export type Auth = ReturnType<typeof createAuth>
