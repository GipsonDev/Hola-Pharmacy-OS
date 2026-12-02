/**
 * Data access for the identity module. Runs as the API's database role (hola_app):
 * tenant tables only through withTenant(); the auth schema is not tenant-scoped.
 */
import { withTenant, type Sql } from '@hola/db'
import type { AppRole } from '@hola/domain'
import type { StaffAccess } from '@hola/rules'

export const LOCKOUT_THRESHOLD = 5
export const LOCKOUT_MINUTES = 15
/** Better Auth's own two-factor lockout (verify-two-factor defaults): 10 failures, 15 minutes. */
export const MFA_LOCKOUT_THRESHOLD = 10

export type LoginContext = { userId: string; organizationId: string; status: 'Active' | 'Suspended' }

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
      const [row] = await sql`select user_id, organization_id, status from app_login_context(${authUserId})`
      return row ? { userId: row.user_id, organizationId: row.organization_id, status: row.status } : null
    },

    async access(organizationId: string, userId: string): Promise<StaffAccess> {
      const rows = await withTenant(
        sql,
        organizationId,
        (tx) => tx`
          select role::text as role, premises_id
          from role_assignments
          where user_id = ${userId}
            and effective_from <= current_date
            and (effective_to is null or effective_to >= current_date)`,
      )
      return { userId, assignments: rows.map((r) => ({ role: r.role as AppRole, premisesId: (r.premises_id as string | null) ?? null })) }
    },

    async isLocked(authUserId: string): Promise<boolean> {
      const [row] = await sql`select 1 from auth.login_failure where user_id = ${authUserId} and locked_until > now()`
      return !!row
    },

    /** Counts one failed password; returns true when this failure locks the account. Atomic under concurrency. */
    async recordFailure(authUserId: string): Promise<boolean> {
      const [row] = await sql`
        insert into auth.login_failure as f (user_id, failed_count, last_failed_at)
        values (${authUserId}, 1, now())
        on conflict (user_id) do update set
          failed_count = case when f.locked_until is not null and f.locked_until <= now() then 1 else f.failed_count + 1 end,
          locked_until = case when f.locked_until is not null and f.locked_until <= now() then null else f.locked_until end,
          last_failed_at = now()
        returning failed_count`
      if ((row!.failed_count as number) < LOCKOUT_THRESHOLD) return false
      const locked = await sql`
        update auth.login_failure set locked_until = now() + make_interval(mins => ${LOCKOUT_MINUTES})
        where user_id = ${authUserId} and (locked_until is null or locked_until <= now())
        returning 1`
      return locked.length > 0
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
        select id, secret, backup_codes, coalesce(failed_verification_count, 0) as failures, locked_until
        from auth.two_factor where user_id = ${authUserId}`
      return row
        ? {
            id: row.id as string,
            secret: row.secret as string,
            backupCodes: row.backup_codes as string,
            failures: row.failures as number,
            lockedUntil: (row.locked_until as Date | null) ?? null,
          }
        : null
    },

    /** Mirrors Better Auth's two-factor lockout so MFA recovery can't be used to guess codes. */
    async recordMfaFailure(twoFactorId: string): Promise<void> {
      await sql`
        update auth.two_factor set
          failed_verification_count = coalesce(failed_verification_count, 0) + 1,
          locked_until = case when coalesce(failed_verification_count, 0) + 1 >= ${MFA_LOCKOUT_THRESHOLD}
                              then now() + make_interval(mins => ${LOCKOUT_MINUTES}) else locked_until end
        where id = ${twoFactorId}`
    },

    async resetMfaFailures(twoFactorId: string, backupCodes?: string): Promise<void> {
      await sql`
        update auth.two_factor set failed_verification_count = 0, locked_until = null
          ${backupCodes === undefined ? sql`` : sql`, backup_codes = ${backupCodes}`}
        where id = ${twoFactorId}`
    },

    /** Loads a user of the caller's organization (RLS) for an unlock decision. */
    async tenantUser(organizationId: string, userId: string) {
      return withTenant(sql, organizationId, async (tx) => {
        const [u] = await tx`select id, auth_user_id from users where id = ${userId}`
        if (!u) return null
        const roles = await tx`
          select role::text as role, premises_id from role_assignments
          where user_id = ${userId} and effective_from <= current_date and (effective_to is null or effective_to >= current_date)`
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
