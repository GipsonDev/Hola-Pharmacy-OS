import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto'
import { isPasswordCompromised } from 'better-auth/plugins/haveibeenpwned'
import { createOTP } from '@better-auth/utils/otp'
import { canUnlockUser } from '@hola/rules'
import { loginFor, MIN_PASSWORD_LENGTH, STAFF_NUMBER_PATTERN, type Auth } from './auth.ts'
import type { AuthAudit } from './audit.ts'
import type { Caller } from './caller.ts'
import type { IdentityRepository } from './repository.ts'

export class IdentityError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

type Deps = { auth: Auth; repo: IdentityRepository; audit: AuthAudit; breachedPasswordCheck: boolean }

/** Better Auth's own "already taken" checks run before the insert and throw these instead. */
const TAKEN_CODES = new Set(['USERNAME_IS_ALREADY_TAKEN', 'USER_ALREADY_EXISTS', 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL'])

/**
 * The login is already taken: a Postgres unique_violation (23505) however deep the adapter wrapped
 * it, or Better Auth's own pre-insert check (whichever loses a race of two creates).
 */
function isUniqueViolation(e: unknown): boolean {
  for (let cur: unknown = e, depth = 0; cur && depth < 5; cur = (cur as { cause?: unknown }).cause, depth++) {
    if ((cur as { code?: unknown }).code === '23505') return true
    const code = (cur as { body?: { code?: unknown } }).body?.code
    if (typeof code === 'string' && TAKEN_CODES.has(code)) return true
  }
  return false
}

/**
 * Creates a login identity for an existing user of the organization and links it.
 * The only way logins are created (public sign-up is disabled). Callers (Step 1.5) must
 * have checked that an Owner/GM is doing this.
 */
/**
 * The checks a new login must pass, without creating anything: lets a caller refuse before it
 * creates the user the login is for. Returns the login (organization code + staff number).
 */
export async function checkStaffLogin(
  deps: Deps,
  input: { organizationId: string; staffNumber: string; password: string },
): Promise<{ login: string }> {
  const staffNumber = input.staffNumber.toLowerCase()
  if (!STAFF_NUMBER_PATTERN.test(staffNumber)) throw new IdentityError(400, 'invalid_staff_number', 'Staff number must be 3–30 letters, digits or hyphens')
  if (input.password.length < MIN_PASSWORD_LENGTH) throw new IdentityError(400, 'password_too_short', `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
  if (deps.breachedPasswordCheck && (await isPasswordCompromised(input.password)))
    throw new IdentityError(400, 'password_compromised', 'This password appears in known data breaches; choose another')
  const code = await deps.repo.organizationLoginCode(input.organizationId)
  if (!code) throw new IdentityError(409, 'organization_login_code_missing', 'Set the organization login code before creating logins')
  // Staff numbers are unique per organization: the stored login carries the organization's code.
  const login = loginFor(code, staffNumber)
  if (await deps.repo.findAuthUser({ username: login }))
    throw new IdentityError(409, 'staff_number_taken', 'This staff number is already used in your organization')
  return { login }
}

export async function createStaffLogin(
  deps: Deps,
  input: {
    organizationId: string
    userId: string
    staffNumber: string
    name: string
    password: string
    email?: string
    /** Set when someone other than the holder chose the password: they must change it before anything else. */
    passwordChangeRequired?: boolean
  },
): Promise<{ authUserId: string; login: string }> {
  const { login } = await checkStaffLogin(deps, input)
  if (!(await deps.repo.tenantUserExistsUnlinked(input.organizationId, input.userId)))
    throw new IdentityError(404, 'user_not_found', 'No unlinked user with this id in the organization')
  const ctx = await deps.auth.$context
  // Staff without email get a placeholder that is never mailed (ADR 0004 §1, answer 4).
  const email = (input.email ?? `staff-${login}@staff.hola.invalid`).toLowerCase()
  let user: { id: string }
  try {
    user = await ctx.internalAdapter.createUser({ email, name: input.name, emailVerified: true, username: login, displayUsername: input.staffNumber } as never, { method: 'admin' })
  } catch (e) {
    // Lost a race for the same staff number, or the email is already in use: a conflict, not a crash.
    if (isUniqueViolation(e)) throw new IdentityError(409, 'login_taken', 'This staff number or email is already used')
    throw e
  }
  try {
    // Before the login is usable (linked), so there is no moment it works without the flag.
    if (input.passwordChangeRequired) await deps.repo.requirePasswordChange(user.id)
    await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await ctx.password.hash(input.password) })
    if (!(await deps.repo.linkAuthUser(input.organizationId, input.userId, user.id))) throw new IdentityError(409, 'already_linked', 'User already has a login')
  } catch (e) {
    await deps.repo.deleteAuthUser(user.id) // no orphan identities
    throw e
  }
  deps.audit.record({ action: 'auth.login.created', authUserId: user.id, userId: input.userId, organizationId: input.organizationId })
  return { authUserId: user.id, login }
}

/** Owner/GM clears another user's password lockout (ADR 0004 condition d). */
export async function unlockUser(deps: Deps, caller: Caller, targetUserId: string, reason: string): Promise<{ wasLocked: boolean }> {
  const target = await deps.repo.tenantUser(caller.organizationId, targetUserId) // RLS: other organizations are invisible
  if (!target) throw new IdentityError(404, 'user_not_found', 'User not found')
  if (!canUnlockUser(caller.access, target.access)) throw new IdentityError(403, 'unlock_not_permitted', 'You cannot unlock this user')
  if (!target.authUserId) throw new IdentityError(404, 'login_not_found', 'This user has no login')
  const wasLocked = await deps.repo.clearFailures(target.authUserId)
  deps.audit.record({
    action: 'auth.unlock',
    authUserId: target.authUserId,
    userId: targetUserId,
    organizationId: caller.organizationId,
    actorUserId: caller.userId,
    reason,
    detail: { wasLocked },
  })
  return { wasLocked }
}

const RECOVERY_FAILED = new IdentityError(401, 'recovery_failed', 'Could not verify. Check the code and try again')
/** Every refusal takes at least this long, so timing does not reveal whether the account exists or is an Owner. */
export const RECOVERY_MIN_FAILURE_MS = 600

/**
 * An Owner who locked themselves out proves identity with their second factor (TOTP or
 * a backup code) and clears the password lockout (ADR 0004 condition d). It does not sign
 * them in. Every refusal looks the same and takes the same minimum time. Attempts count on
 * a recovery counter of their own (5, then 1 hour), reserved before the code is checked, so
 * recovery cannot be used to guess codes or to lock the Owner's normal TOTP sign-in.
 */
export async function recoverOwnerByMfa(deps: Deps, input: { identifier: string; code: string }): Promise<void> {
  const started = Date.now()
  const identifier = input.identifier.trim()
  const authUser = await deps.repo.findAuthUser(identifier.includes('@') ? { email: identifier } : { username: identifier })
  const fail = async (why: string) => {
    deps.audit.record({ action: 'auth.unlock.mfa_recovery_failure', authUserId: authUser?.id, detail: { why } })
    const wait = RECOVERY_MIN_FAILURE_MS - (Date.now() - started)
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    return RECOVERY_FAILED
  }
  if (!authUser || !authUser.twoFactorEnabled) throw await fail('no_mfa_login')
  if (!(await deps.repo.reserveRecoveryAttempt(authUser.id))) throw await fail('recovery_locked')
  const login = await deps.repo.loginContext(authUser.id)
  if (!login || login.status !== 'Active') throw await fail('inactive')
  const access = await deps.repo.access(login.organizationId, login.userId)
  if (!access.assignments.some((a) => a.role === 'Owner')) throw await fail('not_owner')
  const tf = await deps.repo.twoFactorRow(authUser.id)
  if (!tf) throw await fail('no_mfa_login')

  const key = (await deps.auth.$context).secretConfig
  const code = input.code.trim()
  let method: 'totp' | 'backup_code'
  if (/^\d{6}$/.test(code)) {
    method = 'totp'
    const secret = await symmetricDecrypt({ key, data: tf.secret })
    if (!(await createOTP(secret, { period: 30, digits: 6 }).verify(code))) throw await fail('wrong_code')
  } else {
    method = 'backup_code'
    const codes = JSON.parse(await symmetricDecrypt({ key, data: tf.backupCodes })) as string[]
    if (!codes.includes(code)) throw await fail('wrong_code')
    const remaining = await symmetricEncrypt({ key, data: JSON.stringify(codes.filter((c) => c !== code)) })
    // Single use even under concurrency: only one request can swap out the list it read.
    if (!(await deps.repo.replaceBackupCodes(tf.id, tf.backupCodes, remaining))) throw await fail('backup_code_race')
  }
  await deps.repo.clearRecoveryAttempts(authUser.id)
  const wasLocked = await deps.repo.clearFailures(authUser.id)
  deps.audit.record({
    action: 'auth.unlock.mfa_recovery',
    authUserId: authUser.id,
    userId: login.userId,
    organizationId: login.organizationId,
    detail: { wasLocked, method },
  })
}
