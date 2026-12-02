/**
 * Better Auth for people (ADR 0004 §1). Terminals and offline grants are ours (PR C, Phase 5).
 */
import { betterAuth } from 'better-auth'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { username } from 'better-auth/plugins/username'
import { twoFactor } from 'better-auth/plugins/two-factor'
import { haveIBeenPwned } from 'better-auth/plugins/haveibeenpwned'
import { hash, verify } from '@node-rs/argon2'
import { authSchema, type Db } from '@hola/db'
import { uuidv7 } from '@hola/domain'
import type { AuthAudit } from './audit.ts'
import type { IdentityRepository } from './repository.ts'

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
/** Staff numbers: letters, digits and hyphens, 3–30 characters (e.g. mlg-0042). */
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9-]{2,29}$/i

const SIGN_IN_PATHS = new Set(['/sign-in/username', '/sign-in/email'])
const MFA_VERIFY_PATHS = new Set(['/two-factor/verify-totp', '/two-factor/verify-backup-code'])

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
        hash: (password) => hash(password, { algorithm: 2 /* Argon2id */ }),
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
        if (!SIGN_IN_PATHS.has(ctx.path)) return
        const target = await repo.findAuthUser(signInIdentifier(ctx.path, ctx.body))
        if (!target) return // unknown user: Better Auth answers with the same generic error
        if (await repo.isLocked(target.id)) {
          audit.record({ action: 'auth.sign_in.refused_locked', authUserId: target.id })
          throw genericSignInError(ctx.path)
        }
        const login = await repo.loginContext(target.id)
        if (!login || login.status !== 'Active') {
          audit.record({ action: 'auth.sign_in.refused_inactive', authUserId: target.id, userId: login?.userId, organizationId: login?.organizationId })
          throw genericSignInError(ctx.path)
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const returned = ctx.context.returned
        if (SIGN_IN_PATHS.has(ctx.path)) {
          const target = await repo.findAuthUser(signInIdentifier(ctx.path, ctx.body))
          if (isApiError(returned)) {
            if (!target || returned.status !== 'UNAUTHORIZED') return
            const lockedNow = await repo.recordFailure(target.id)
            audit.record({ action: 'auth.sign_in.failure', authUserId: target.id })
            if (lockedNow) audit.record({ action: 'auth.lockout', authUserId: target.id })
            return
          }
          if (!target) return
          await repo.clearFailures(target.id) // the password was right
          // With MFA on, Better Auth's two-factor plugin always withholds the session and asks for
          // the second factor. Its response is set after this hook runs, so decide on the flag.
          const mfaPending = target.twoFactorEnabled
          audit.record({ action: mfaPending ? 'auth.sign_in.mfa_pending' : 'auth.sign_in.success', authUserId: target.id })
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
      username({ minUsernameLength: 3, maxUsernameLength: 30, usernameValidator: (u) => USERNAME_PATTERN.test(u) }),
      twoFactor({ issuer: 'Hola Pharmacy OS' }),
      ...(config.breachedPasswordCheck ? [haveIBeenPwned()] : []),
    ],
  })
}

export type Auth = ReturnType<typeof createAuth>
