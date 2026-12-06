/**
 * Data access for the identity module. Runs as the API's database role (hola_app):
 * tenant tables only through withTenant(); the auth schema is not tenant-scoped.
 */
import { withTenant, type Sql } from '@hola/db'
import type { AppRole } from '@hola/domain'
import type { StaffAccess } from '@hola/rules'

export const LOCKOUT_THRESHOLD = 5
export const LOCKOUT_MINUTES = 15
/** Owner MFA recovery: its own counter (not Better Auth's two-factor lock), 5 failures lock it for 1 hour. */
export const RECOVERY_THRESHOLD = 5
export const RECOVERY_LOCK_MINUTES = 60

export type LoginContext = { userId: string; organizationId: string; status: 'Active' | 'Suspended'; passwordChangeRequired: boolean }

export function identityRepository(sql: Sql) {
  return {
    async findAuthUser(identifier: { username?: string | undefined; email?: string | undefined }): Promise<{ id: string; twoFactorEnabled: boolean } | null> {
      const rows = identifier.username
        ? await sql`select id, coalesce(two_factor_enabled, false) as tfa from auth."user" where username = ${identifier.username.toLowerCase()}`
        : identifier.email
          ? await sql`select id, coalesce(two_factor_enabled, false) as tfa from auth."user" where email = ${identifier.email.toLowerCase()}`
          : []
      return rows[0] ? { id: rows[0].id as string, twoFactorEnabled: rows[0].tfa as boolean } : null
    },

    /** The only tenant lookup that happens before a tenant is known (SECURITY DEFINER, migration 0002). */
    async loginContext(authUserId: string): Promise<LoginContext | null> {
      const [row] = await sql`
        select l.user_id, l.organization_id, l.status, coalesce(a.password_change_required, false) as pcr
        from app_login_context(${authUserId}) l left join auth."user" a on a.id = ${authUserId}`
      return row ? { userId: row.user_id, organizationId: row.organization_id, status: row.status, passwordChangeRequired: row.pcr === true } : null
    },

    /** A login whose password someone else chose: its holder must change it first (review of Step 1.5 PR A). */
    async requirePasswordChange(authUserId: string): Promise<void> {
      await sql`update auth."user" set password_change_required = true where id = ${authUserId}`
    },

    async clearPasswordChange(authUserId: string): Promise<void> {
      await sql`update auth."user" set password_change_required = false where id = ${authUserId}`
    },

    /** Ends every other session of a user (after a password change: whoever knew the old one is signed out). */
    async deleteOtherSessions(authUserId: string, keepSessionId: string): Promise<number> {
      const rows = await sql`delete from auth.session where user_id = ${authUserId} and id <> ${keepSessionId} returning 1`
      return rows.length
    },

    async access(organizationId: string, userId: string): Promise<StaffAccess> {
      const rows = await withTenant(
        sql,
        organizationId,
        (tx) => tx`
          select role::text as role, premises_id
          from role_assignments
          where user_id = ${userId}
            and effective_from <= app_business_day()
            and (effective_to is null or effective_to >= app_business_day())`,
      )
      return { userId, assignments: rows.map((r) => ({ role: r.role as AppRole, premisesId: (r.premises_id as string | null) ?? null })) }
    },

    /**
     * Counts a password attempt BEFORE the password is checked, in one atomic statement, so
     * parallel guesses cannot race past the lockout. Returns the attempt number, or null if
     * the account is locked (nothing counted). The 5th attempt sets the lock; a successful
     * sign-in clears the row (clearFailures).
     */
    async reserveAttempt(authUserId: string): Promise<number | null> {
      const rows = await sql`
        insert into auth.login_failure as f (user_id, failed_count, locked_until, last_failed_at)
        values (${authUserId}, 1, null, now())
        on conflict (user_id) do update set
          failed_count = case when f.locked_until is not null then 1 else f.failed_count + 1 end,
          locked_until = case when (case when f.locked_until is not null then 1 else f.failed_count + 1 end) >= ${LOCKOUT_THRESHOLD}
                              then now() + make_interval(mins => ${LOCKOUT_MINUTES}) else null end,
          last_failed_at = now()
        where f.locked_until is null or f.locked_until <= now()
        returning failed_count`
      return rows.length === 0 ? null : (rows[0]!.failed_count as number)
    },

    /**
     * Gives back an attempt reserved by reserveAttempt() when the password was never actually
     * checked (e.g. the new password was rejected first). If that attempt was the one that set
     * the lock, the lock goes too.
     */
    async releaseAttempt(authUserId: string): Promise<void> {
      await sql`
        update auth.login_failure set
          locked_until = case when failed_count = ${LOCKOUT_THRESHOLD} then null else locked_until end,
          failed_count = greatest(failed_count - 1, 0)
        where user_id = ${authUserId}`
    },

    async organizationLoginCode(organizationId: string): Promise<string | null> {
      const [row] = await withTenant(sql, organizationId, (tx) => tx`select login_code from organizations where id = ${organizationId}`)
      return (row?.login_code as string | null | undefined) ?? null
    },

    async failureState(authUserId: string): Promise<{ count: number; locked: boolean } | null> {
      const [row] = await sql`select failed_count, coalesce(locked_until > now(), false) as locked from auth.login_failure where user_id = ${authUserId}`
      return row ? { count: row.failed_count as number, locked: row.locked as boolean } : null
    },

    async clearFailures(authUserId: string): Promise<boolean> {
      const rows = await sql`delete from auth.login_failure where user_id = ${authUserId} returning locked_until > now() as was_locked`
      return rows[0]?.was_locked === true
    },

    async deleteSession(sessionId: string): Promise<void> {
      await sql`delete from auth.session where id = ${sessionId}`
    },

    async deleteAllSessions(authUserId: string): Promise<number> {
      const rows = await sql`delete from auth.session where user_id = ${authUserId} returning 1`
      return rows.length
    },

    async twoFactorRow(authUserId: string) {
      const [row] = await sql`
        select id, secret, backup_codes
        from auth.two_factor where user_id = ${authUserId}`
      return row
        ? {
            id: row.id as string,
            secret: row.secret as string,
            backupCodes: row.backup_codes as string,
          }
        : null
    },

    /**
     * Owner MFA recovery attempts, counted BEFORE the code is checked (like reserveAttempt),
     * on a counter of their own so they never lock the Owner's normal TOTP sign-in.
     * Returns false if recovery is locked for this account (nothing counted).
     */
    async reserveRecoveryAttempt(authUserId: string): Promise<boolean> {
      const rows = await sql`
        insert into auth.mfa_recovery_failure as f (user_id, failed_count, locked_until, last_failed_at)
        values (${authUserId}, 1, null, now())
        on conflict (user_id) do update set
          failed_count = case when f.locked_until is not null then 1 else f.failed_count + 1 end,
          locked_until = case when (case when f.locked_until is not null then 1 else f.failed_count + 1 end) >= ${RECOVERY_THRESHOLD}
                              then now() + make_interval(mins => ${RECOVERY_LOCK_MINUTES}) else null end,
          last_failed_at = now()
        where f.locked_until is null or f.locked_until <= now()
        returning 1`
      return rows.length === 1
    },

    async clearRecoveryAttempts(authUserId: string): Promise<void> {
      await sql`delete from auth.mfa_recovery_failure where user_id = ${authUserId}`
    },

    /** Spends a backup code only if nobody else changed the list meanwhile (compare-and-swap). */
    async replaceBackupCodes(twoFactorId: string, expected: string, next: string): Promise<boolean> {
      const rows = await sql`
        update auth.two_factor set backup_codes = ${next}
        where id = ${twoFactorId} and backup_codes = ${expected}
        returning 1`
      return rows.length === 1
    },

    /** Loads a user of the caller's organization (RLS) for an unlock decision. */
    async tenantUser(organizationId: string, userId: string) {
      return withTenant(sql, organizationId, async (tx) => {
        const [u] = await tx`select id, auth_user_id from users where id = ${userId}`
        if (!u) return null
        const roles = await tx`
          select role::text as role, premises_id from role_assignments
          where user_id = ${userId} and effective_from <= app_business_day() and (effective_to is null or effective_to >= app_business_day())`
        return {
          authUserId: (u.auth_user_id as string | null) ?? null,
          access: { userId, assignments: roles.map((r) => ({ role: r.role as AppRole, premisesId: (r.premises_id as string | null) ?? null })) },
        }
      })
    },

    async premises(organizationId: string, premisesId: string) {
      const [row] = await withTenant(sql, organizationId, (tx) => tx`select id, code, name, category from premises where id = ${premisesId}`)
      return row ? { id: row.id as string, code: row.code as string, name: row.name as string, category: row.category as string } : null
    },

    /** Links a tenant user to a login identity; false if the user is missing or already linked. */
    async linkAuthUser(organizationId: string, userId: string, authUserId: string): Promise<boolean> {
      const rows = await withTenant(
        sql,
        organizationId,
        (tx) => tx`update users set auth_user_id = ${authUserId} where id = ${userId} and auth_user_id is null returning id`,
      )
      return rows.length === 1
    },

    async tenantUserExistsUnlinked(organizationId: string, userId: string): Promise<boolean> {
      const rows = await withTenant(sql, organizationId, (tx) => tx`select 1 from users where id = ${userId} and auth_user_id is null`)
      return rows.length === 1
    },

    async deleteAuthUser(authUserId: string): Promise<void> {
      await sql`delete from auth."user" where id = ${authUserId}`
    },
  }
}

export type IdentityRepository = ReturnType<typeof identityRepository>
