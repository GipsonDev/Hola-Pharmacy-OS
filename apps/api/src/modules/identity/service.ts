import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto'
import { isPasswordCompromised } from 'better-auth/plugins/haveibeenpwned'
import { createOTP } from '@better-auth/utils/otp'
import { canUnlockUser } from '@hola/rules'
import { MIN_PASSWORD_LENGTH, USERNAME_PATTERN, type Auth } from './auth.ts'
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

/**
 * Creates a login identity for an existing user of the organization and links it.
 * The only way logins are created (public sign-up is disabled). Callers (Step 1.5) must
 * have checked that an Owner/GM is doing this.
 */
export async function createStaffLogin(
  deps: Deps,
  input: { organizationId: string; userId: string; username: string; name: string; password: string; email?: string },
): Promise<{ authUserId: string }> {
  const username = input.username.toLowerCase()
  if (!USERNAME_PATTERN.test(username)) throw new IdentityError(400, 'invalid_username', 'Staff number must be 3–30 letters, digits or hyphens')
  if (input.password.length < MIN_PASSWORD_LENGTH) throw new IdentityError(400, 'password_too_short', `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
  if (deps.breachedPasswordCheck && (await isPasswordCompromised(input.password)))
    throw new IdentityError(400, 'password_compromised', 'This password appears in known data breaches; choose another')
  if (!(await deps.repo.tenantUserExistsUnlinked(input.organizationId, input.userId)))
    throw new IdentityError(404, 'user_not_found', 'No unlinked user with this id in the organization')

  const ctx = await deps.auth.$context
  // Staff without email get a placeholder that is never mailed (ADR 0004 §1, answer 4).
  const email = (input.email ?? `staff-${username}@staff.hola.invalid`).toLowerCase()
  const user = await ctx.internalAdapter.createUser({ email, name: input.name, emailVerified: true, username, displayUsername: input.username } as never, { method: 'admin' })
  try {
    await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await ctx.password.hash(input.password) })
    if (!(await deps.repo.linkAuthUser(input.organizationId, input.userId, user.id))) throw new IdentityError(409, 'already_linked', 'User already has a login')
  } catch (e) {
    await deps.repo.deleteAuthUser(user.id) // no orphan identities
    throw e
  }
  deps.audit.record({ action: 'auth.login.created', authUserId: user.id, userId: input.userId, organizationId: input.organizationId })
  return { authUserId: user.id }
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

/**
 * An Owner who locked themselves out proves identity with their second factor (TOTP or
 * a backup code) and clears the password lockout (ADR 0004 condition d). It does not sign
 * them in. Every refusal looks the same. Failures count towards Better Auth's own
 * two-factor lockout, so this cannot be used to guess codes.
 */
export async function recoverOwnerByMfa(deps: Deps, input: { identifier: string; code: string }): Promise<void> {
  const identifier = input.identifier.trim()
  const authUser = await deps.repo.findAuthUser(identifier.includes('@') ? { email: identifier } : { username: identifier })
  const fail = (why: string) => {
    deps.audit.record({ action: 'auth.unlock.mfa_recovery_failure', authUserId: authUser?.id, detail: { why } })
    return RECOVERY_FAILED
  }
  if (!authUser || !authUser.twoFactorEnabled) throw fail('no_mfa_login')
  const login = await deps.repo.loginContext(authUser.id)
  if (!login || login.status !== 'Active') throw fail('inactive')
  const access = await deps.repo.access(login.organizationId, login.userId)
  if (!access.assignments.some((a) => a.role === 'Owner')) throw fail('not_owner')
  const tf = await deps.repo.twoFactorRow(authUser.id)
  if (!tf) throw fail('no_mfa_login')
  if (tf.lockedUntil && tf.lockedUntil.getTime() > Date.now()) throw fail('mfa_locked')

  const key = (await deps.auth.$context).secretConfig
  const code = input.code.trim()
  let ok = false
  let remainingBackupCodes: string | undefined
  if (/^\d{6}$/.test(code)) {
    const secret = await symmetricDecrypt({ key, data: tf.secret })
    ok = await createOTP(secret, { period: 30, digits: 6 }).verify(code)
  } else {
    const codes = JSON.parse(await symmetricDecrypt({ key, data: tf.backupCodes })) as string[]
    if (codes.includes(code)) {
      ok = true
      remainingBackupCodes = await symmetricEncrypt({ key, data: JSON.stringify(codes.filter((c) => c !== code)) }) // single use
    }
  }
  if (!ok) {
    await deps.repo.recordMfaFailure(tf.id)
    throw fail('wrong_code')
  }
  await deps.repo.resetMfaFailures(tf.id, remainingBackupCodes)
  const wasLocked = await deps.repo.clearFailures(authUser.id)
  deps.audit.record({
    action: 'auth.unlock.mfa_recovery',
    authUserId: authUser.id,
    userId: login.userId,
    organizationId: login.organizationId,
    detail: { wasLocked, method: remainingBackupCodes === undefined ? 'totp' : 'backup_code' },
  })
}
