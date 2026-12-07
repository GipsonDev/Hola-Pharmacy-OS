/**
 * The first Owner of an organization (raised 7 Dec 2026): the one account nobody else can create,
 * since every other login is created by an Owner or General Manager on the People screens.
 *
 * Creates the organization with its login code, the person, an open-ended Owner role and their login.
 * The login must change its password at first sign-in, and the Owner role then makes them set up
 * two-step verification before anything else. Refused when the organization already has an Owner with
 * a login: after that, people are added only from the People screens.
 *
 * Writing happens in two steps that cannot share a transaction: the organization, person and role (as
 * the database owner, since the API's role cannot create organizations), then the login (through the
 * identity module, exactly as the API stores it). If the login step fails, running the command again
 * with the same organization and name gives that Owner their login and creates nothing twice.
 */
import { withTenant, type Sql, type TransactionSql } from '@hola/db'
import { appendAudit } from '../audit/service.ts'
import { MIN_PASSWORD_LENGTH, STAFF_NUMBER_PATTERN } from '../identity/auth.ts'
import { createStaffLogin, IdentityError } from '../identity/service.ts'
import type { Auth } from '../identity/auth.ts'
import type { AuthAudit } from '../identity/audit.ts'
import type { IdentityRepository } from '../identity/repository.ts'

export class SetupError extends Error {}

export type FirstOwnerDeps = {
  /** The database owner (DATABASE_URL): creates the organization, which the API's role may not. */
  owner: Sql
  /** The API's identity module, on the API's own database role. */
  identity: { auth: Auth; repo: IdentityRepository; audit: AuthAudit }
  breachedPasswordCheck: boolean
}

export type FirstOwnerInput = {
  organizationName: string
  loginCode: string
  fullName: string
  staffNumber: string
  email?: string | null
  password: string
  /** Who ran the command (the operating-system user), kept in the audit record. */
  operator: string
}

export type FirstOwnerResult = { organizationId: string; userId: string; login: string; organizationCreated: boolean }

const LOGIN_CODE = /^[a-z0-9]{2,12}$/
/** Marks the records this command writes, as a request id marks the API's. */
export const SETUP_CORRELATION_ID = 'setup:create-owner'

function check(input: FirstOwnerInput) {
  if (!input.organizationName.trim() || input.organizationName.trim().length > 120) throw new SetupError('Give the organization a name (at most 120 characters)')
  if (!LOGIN_CODE.test(input.loginCode)) throw new SetupError('The login code must be 2 to 12 lowercase letters or digits, for example hola')
  if (!input.fullName.trim() || input.fullName.trim().length > 120) throw new SetupError('Give the Owner a name (at most 120 characters)')
  if (!STAFF_NUMBER_PATTERN.test(input.staffNumber)) throw new SetupError('The staff number must be 3 to 30 letters, digits or hyphens, for example owner01')
  if (input.password.length < MIN_PASSWORD_LENGTH) throw new SetupError(`The password must be at least ${MIN_PASSWORD_LENGTH} characters`)
  if (input.password.length > 200) throw new SetupError('The password must be at most 200 characters')
}

export async function createFirstOwner(deps: FirstOwnerDeps, raw: FirstOwnerInput): Promise<FirstOwnerResult> {
  const input = {
    ...raw,
    organizationName: raw.organizationName.trim(),
    loginCode: raw.loginCode.trim().toLowerCase(),
    fullName: raw.fullName.trim(),
    staffNumber: raw.staffNumber.trim().toLowerCase(),
    email: raw.email?.trim().toLowerCase() || null,
  }
  check(input)
  const reason = `First Owner set up with the create-owner command by ${input.operator}`
  const audit = (userId: string) => ({ actorUserId: userId, actorRole: null, correlationId: SETUP_CORRELATION_ID, reason })

  const [existing] = await deps.owner`select id, name from organizations where login_code = ${input.loginCode}`
  const step1 = existing
    ? await resume(deps.owner, existing.id as string, existing.name as string, input)
    : ((await deps.owner.begin(async (tx) => {
        const [o] = await tx`insert into organizations (name, login_code) values (${input.organizationName}, ${input.loginCode}) returning id`
        const organizationId = o!.id as string
        return withTenantTx(tx, organizationId, async () => {
          const [u] = await tx`insert into users (organization_id, full_name, email) values (${organizationId}, ${input.fullName}, ${input.email}) returning id`
          const userId = u!.id as string
          const [ra] = await tx`
            insert into role_assignments (organization_id, user_id, role, premises_id)
            values (${organizationId}, ${userId}, 'Owner', null)
            returning id, effective_from::text as effective_from`
          // The Owner is the actor of their own creation: there is nobody else yet. The reason names who ran it.
          await appendAudit(tx, organizationId, { ...audit(userId), action: 'organization.created', entityType: 'organization', entityId: organizationId, after: { name: input.organizationName, loginCode: input.loginCode } })
          await appendAudit(tx, organizationId, { ...audit(userId), action: 'user.created', entityType: 'user', entityId: userId, after: { fullName: input.fullName, email: input.email } })
          await appendAudit(tx, organizationId, {
            ...audit(userId),
            action: 'role.assigned',
            entityType: 'role_assignment',
            entityId: ra!.id as string,
            after: { userId, role: 'Owner', premisesId: null, effectiveFrom: ra!.effective_from, effectiveTo: null },
          })
          return { organizationId, userId, organizationCreated: true }
        })
      })) as { organizationId: string; userId: string; organizationCreated: boolean })

  let login: string
  try {
    ;({ login } = await createStaffLogin(
      { ...deps.identity, breachedPasswordCheck: deps.breachedPasswordCheck },
      { organizationId: step1.organizationId, userId: step1.userId, staffNumber: input.staffNumber, name: input.fullName, password: input.password, passwordChangeRequired: true },
    ))
  } catch (e) {
    const why = e instanceof IdentityError ? e.message : String(e)
    throw new SetupError(`The organization and Owner were saved, but the login was not: ${why}. Run the command again with the same organization, login code and name to give them their login.`)
  }
  await withTenant(deps.owner, step1.organizationId, (tx) =>
    appendAudit(tx, step1.organizationId, { ...audit(step1.userId), action: 'user.login_created', entityType: 'user', entityId: step1.userId, after: { login } }),
  )
  return { ...step1, login }
}

/** Runs `work` with the organization set for row-level security, inside an open transaction. */
async function withTenantTx<T>(tx: TransactionSql, organizationId: string, work: () => Promise<T>): Promise<T> {
  await tx`select set_config('app.organization_id', ${organizationId}, true)`
  return work()
}

/**
 * The organization exists already: only a run that stopped before the login may continue, for the same
 * Owner. Anything else is refused, so the command can never add a second Owner or take over an organization.
 */
async function resume(owner: Sql, organizationId: string, name: string, input: { organizationName: string; fullName: string }) {
  if (name !== input.organizationName) throw new SetupError(`The login code is already used by another organization ("${name}")`)
  return withTenant(owner, organizationId, async (tx) => {
    // Only an organization exactly as a stopped run left it: its three setup records, one person, no premises.
    // Never one in use, even if its only Owner has no login (security review: no taking over a live organization).
    const events = await tx`select action, correlation_id from audit_events where organization_id = ${organizationId} order by chain_position`
    const untouched =
      events.length === 3 &&
      events.every((e, i) => e.correlation_id === SETUP_CORRELATION_ID && e.action === ['organization.created', 'user.created', 'role.assigned'][i]) &&
      Number((await tx`select count(*)::int as n from users where organization_id = ${organizationId}`)[0]!.n) === 1 &&
      Number((await tx`select count(*)::int as n from premises where organization_id = ${organizationId}`)[0]!.n) === 0
    const owners = await tx`
      select u.id, u.full_name, u.auth_user_id, u.status from role_assignments ra join users u on u.id = ra.user_id
      where ra.organization_id = ${organizationId} and ra.role = 'Owner'
        and ra.effective_from <= app_business_day() and (ra.effective_to is null or ra.effective_to >= app_business_day())`
    if (owners.some((o) => o.auth_user_id !== null)) throw new SetupError('This organization already has an Owner with a login. Add people from the People screens.')
    const waiting = owners.filter((o) => o.full_name === input.fullName && o.status === 'Active')
    if (!untouched || owners.length !== 1 || waiting.length !== 1) throw new SetupError('This organization exists but not as a stopped run of this command for that name: nothing was changed')
    return { organizationId, userId: waiting[0]!.id as string, organizationCreated: false }
  })
}
