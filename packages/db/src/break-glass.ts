/**
 * Owner break-glass (ADR 0004): clears an Owner's password, MFA-recovery and TOTP locks
 * when an attack keeps them locked out. Owner accounts only. It does not change the
 * password or MFA, and does not sign anyone in. Run by the database owner:
 *
 *   pnpm db:break-glass --login hola.owner-001 --reason "Owner locked out by repeated attempts, identity confirmed in person"
 *
 * Every use is recorded in auth.break_glass_log (the API role cannot read or change it).
 */
import { userInfo } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import postgres from 'postgres'

export type BreakGlassResult = { authUserId: string; userId: string; organizationId: string; logId: string }

export async function breakGlassUnlockOwner(
  owner: postgres.Sql,
  input: { login: string; reason: string; operator: string },
): Promise<BreakGlassResult> {
  const reason = input.reason.trim()
  if (reason.length < 10) throw new Error('Give a reason of at least 10 characters')
  const login = input.login.trim().toLowerCase()

  return (await owner.begin(async (tx) => {
    const [target] = await tx`
      select a.id as auth_user_id, u.id as user_id, u.organization_id, u.status
      from auth."user" a join public.users u on u.auth_user_id = a.id
      where a.username = ${login} or a.email = ${login}
      for update of a`
    if (!target) throw new Error('No login with that username or email')
    if (target.status !== 'Active') throw new Error('That user is suspended; break-glass does not reactivate users')
    const [isOwner] = await tx`
      select 1 from public.role_assignments
      where user_id = ${target.user_id} and role = 'Owner'
        and effective_from <= public.app_business_day() and (effective_to is null or effective_to >= public.app_business_day())`
    if (!isOwner) throw new Error('Break-glass is for Owner accounts only')

    await tx`delete from auth.login_failure where user_id = ${target.auth_user_id}`
    await tx`delete from auth.mfa_recovery_failure where user_id = ${target.auth_user_id}`
    await tx`update auth.two_factor set failed_verification_count = 0, locked_until = null where user_id = ${target.auth_user_id}`
    const [log] = await tx`
      insert into auth.break_glass_log (target_auth_user_id, user_id, organization_id, reason, operator)
      values (${target.auth_user_id}, ${target.user_id}, ${target.organization_id}, ${reason}, ${input.operator})
      returning id`
    return { authUserId: target.auth_user_id, userId: target.user_id, organizationId: target.organization_id, logId: log!.id }
  })) as BreakGlassResult
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)))
  } catch {
    // no .env file: the check below reports what is missing
  }
  const { values } = parseArgs({ options: { login: { type: 'string' }, reason: { type: 'string' } } })
  if (!values.login || !values.reason) throw new Error('Usage: pnpm db:break-glass --login <staff login or email> --reason "<why, at least 10 characters>"')
  const ownerUrl = process.env.DATABASE_URL
  if (!ownerUrl) throw new Error('DATABASE_URL (the database owner) must be set')
  const owner = postgres(ownerUrl, { max: 1, onnotice: () => {} })
  try {
    const r = await breakGlassUnlockOwner(owner, { login: values.login, reason: values.reason, operator: userInfo().username })
    console.log(`Locks cleared for Owner user ${r.userId} (organization ${r.organizationId}); logged as ${r.logId}`)
  } finally {
    await owner.end()
  }
}
