/**
 * People (spec §5, §3.3; Phase 1 Step 1.5, PR A): users, their logins and their role assignments.
 * Every change and its audit record are written in ONE withTenant transaction, under a per-organization
 * lock so the "one active Owner" and "no duplicate role" checks cannot race. Permissions are the pure
 * rules in packages/rules (canSeeStaff, canSeeUser, canManageUser, canAssignRole). Nothing is deleted:
 * roles end (effective_to), users are suspended.
 */
import { withTenant, type Sql, type TransactionSql } from '@hola/db'
import type { AppRole } from '@hola/domain'
import {
  canAssignRole,
  canLiftSuspension,
  canManageUser,
  canSeeStaff,
  canSeeUser,
  earliestLastDay,
  previousDay,
  roleAssignmentProblem,
  type PicFacts,
  type StaffAccess,
} from '@hola/rules'
import type { Caller } from '../identity/caller.ts'
import type { Identity } from '../identity/routes.ts'
import { checkStaffLogin, createStaffLogin, IdentityError } from '../identity/service.ts'
import { appendAudit, lastAuditEvent } from '../audit/service.ts'

export class PeopleError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** Extra fields for the error body (e.g. the id of a user created before their login failed). */
    readonly detail?: Record<string, string>,
  ) {
    super(code)
  }
}

export type PeopleDeps = { sql: Sql; identity: Pick<Identity, 'auth' | 'repo' | 'audit'>; breachedPasswordCheck: boolean }

export type Assignment = { id: string; role: AppRole; premisesId: string | null; effectiveFrom: string; effectiveTo: string | null }
export type UserView = {
  id: string
  fullName: string
  email: string | null
  status: 'Active' | 'Suspended'
  login: string | null
  /** Current and future assignments (ended ones are history, in the audit trail). */
  assignments: Assignment[]
}

const day = (v: unknown): string | null => (v == null ? null : String(v).slice(0, 10))
const assignment = (r: Record<string, unknown>): Assignment => ({
  id: r.id as string,
  role: r.role as AppRole,
  premisesId: (r.premises_id as string | null) ?? null,
  effectiveFrom: day(r.effective_from)!,
  effectiveTo: day(r.effective_to),
})
const accessOf = (u: UserView): StaffAccess => ({ userId: u.id, assignments: u.assignments })

function actingRole(c: Caller): AppRole | null {
  for (const r of ['Owner', 'General Manager'] as const) if (c.roles.includes(r)) return r
  return c.roles[0] ?? null
}

/** One transaction per change, holding the organization's people lock. */
function locked<T>(sql: Sql, c: Caller, work: (t: TransactionSql) => Promise<T>): Promise<T> {
  return withTenant(sql, c.organizationId, async (t) => {
    await t`select pg_advisory_xact_lock(hashtextextended(${'people:' + c.organizationId}::text, 0::bigint))`
    return work(t)
  })
}

async function today(t: TransactionSql): Promise<string> {
  const [r] = await t`select app_business_day()::text as d`
  return r!.d as string
}

/** Users of the organization (RLS), with their current and future assignments and login name. */
async function loadUsers(t: TransactionSql, onlyId?: string, lock = false): Promise<UserView[]> {
  const users = onlyId
    ? lock
      ? await t`select u.id, u.full_name, u.email, u.status, a.username from users u left join auth."user" a on a.id = u.auth_user_id where u.id = ${onlyId} for update of u`
      : await t`select u.id, u.full_name, u.email, u.status, a.username from users u left join auth."user" a on a.id = u.auth_user_id where u.id = ${onlyId}`
    : await t`select u.id, u.full_name, u.email, u.status, a.username from users u left join auth."user" a on a.id = u.auth_user_id order by u.full_name`
  if (users.length === 0) return []
  const ids = users.map((u) => u.id as string)
  const rows = await t`
    select id, user_id, role::text as role, premises_id, effective_from::text as effective_from, effective_to::text as effective_to
    from role_assignments
    where user_id = any(${ids}::uuid[]) and (effective_to is null or effective_to >= app_business_day())
    order by effective_from, role`
  return users.map((u) => ({
    id: u.id as string,
    fullName: u.full_name as string,
    email: (u.email as string | null) ?? null,
    status: u.status as 'Active' | 'Suspended',
    login: (u.username as string | null) ?? null,
    assignments: rows.filter((r) => r.user_id === u.id).map(assignment),
  }))
}

/** A user the caller may see, or 404 (another organization's, or outside a GM's premises). */
async function visibleUser(t: TransactionSql, c: Caller, id: string, lock = false): Promise<UserView> {
  if (!canSeeStaff(c.access)) throw new PeopleError(403, 'not_permitted')
  const [u] = await loadUsers(t, id, lock)
  if (!u || !canSeeUser(c.access, accessOf(u))) throw new PeopleError(404, 'user_not_found')
  return u
}

/** A user the caller may change (details, status, login, roles): never themselves. */
async function manageableUser(t: TransactionSql, c: Caller, id: string): Promise<UserView> {
  if (id === c.userId) throw new PeopleError(403, 'cannot_change_self')
  const u = await visibleUser(t, c, id, true)
  if (!canManageUser(c.access, accessOf(u))) throw new PeopleError(403, 'not_permitted')
  return u
}

/** Refuses a change that would leave no active Owner (open-ended Owner role, Active user). */
async function keepAnOwner(t: TransactionSql, except: { userId?: string; assignmentId?: string }) {
  const [r] = await t`
    select count(*)::int as n from role_assignments ra join users u on u.id = ra.user_id
    where ra.role = 'Owner' and u.status = 'Active' and ra.effective_from <= app_business_day() and ra.effective_to is null
      and ra.user_id is distinct from ${except.userId ?? null}::uuid and ra.id is distinct from ${except.assignmentId ?? null}::uuid`
  if ((r!.n as number) < 1) throw new PeopleError(409, 'last_owner')
}

/** Database refusals the service did not anticipate, as API errors. */
function dbError(e: unknown): never {
  // Only the trigger's own refusal; any other permission error (e.g. a missing grant) stays a 500.
  if ((e as { message?: unknown })?.message === 'Premises belongs to another organization') throw new PeopleError(404, 'premises_not_found')
  throw e
}

async function insertAssignment(
  t: TransactionSql,
  c: Caller,
  userId: string,
  a: { role: AppRole; premisesId: string | null; effectiveFrom: string; effectiveTo: string | null },
): Promise<Assignment> {
  const [overlap] = await t`
    select 1 from role_assignments
    where user_id = ${userId} and role = ${a.role}::app_role and premises_id is not distinct from ${a.premisesId}::uuid
      and (effective_to is null or effective_to >= ${a.effectiveFrom}::date)
      and (${a.effectiveTo}::date is null or effective_from <= ${a.effectiveTo}::date)`
  if (overlap) throw new PeopleError(409, 'role_already_assigned')
  const [r] = await t`
    insert into role_assignments (organization_id, user_id, role, premises_id, effective_from, effective_to)
    values (${c.organizationId}, ${userId}, ${a.role}::app_role, ${a.premisesId}, ${a.effectiveFrom}::date, ${a.effectiveTo}::date)
    returning id, role::text as role, premises_id, effective_from::text as effective_from, effective_to::text as effective_to`.catch(dbError)
  const created = assignment(r!)
  await appendAudit(t, c.organizationId, {
    actorUserId: c.userId,
    actorRole: actingRole(c),
    premisesId: created.premisesId,
    action: 'role.assigned',
    entityType: 'role_assignment',
    entityId: created.id,
    after: { userId, ...created },
  })
  return created
}

async function checkAssignment(t: TransactionSql, c: Caller, input: { role: AppRole; premisesId: string | null; effectiveFrom?: string | undefined; effectiveTo?: string | null | undefined }) {
  if (!canAssignRole(c.access, input)) throw new PeopleError(403, 'not_permitted')
  const a = { role: input.role, premisesId: input.premisesId, effectiveFrom: input.effectiveFrom ?? (await today(t)), effectiveTo: input.effectiveTo ?? null }
  const problem = roleAssignmentProblem(a, await today(t))
  if (problem) throw new PeopleError(400, problem)
  return a
}

/** Identity's refusals keep their codes (messages are localised by the route). */
function identityError(e: unknown): never {
  if (e instanceof IdentityError) throw new PeopleError(e.status, e.code)
  throw e
}

/**
 * For naming a premises' PIC (Step 1.6): the user's name if they are Active and hold the Superintendent /
 * PIC role at that premises today, otherwise null. Inside the caller's transaction.
 */
export async function picCandidate(t: TransactionSql, userId: string, premisesId: string): Promise<{ fullName: string } | null> {
  const [r] = await t`
    select u.full_name from users u
    where u.id = ${userId} and u.status = 'Active' and exists (
      select 1 from role_assignments ra
      where ra.user_id = u.id and ra.role = 'Superintendent / PIC' and ra.premises_id = ${premisesId}
        and ra.effective_from <= app_business_day() and (ra.effective_to is null or ra.effective_to >= app_business_day()))`
  return r ? { fullName: r.full_name as string } : null
}

/**
 * The named PIC as they are now, for the premises gate (review of Step 1.6): whether they are a user of
 * the organization (RLS), their current status and their role assignments. Inside the caller's transaction.
 */
export async function picFacts(t: TransactionSql, userId: string): Promise<PicFacts> {
  const [u] = await t`select status from users where id = ${userId}`
  if (!u) return { inOrganization: false, statusAtOccurredAt: null, assignments: [] }
  const rows = await t`select role::text as role, premises_id, effective_from::text as effective_from, effective_to::text as effective_to
    from role_assignments where user_id = ${userId}`
  return {
    inOrganization: true,
    statusAtOccurredAt: u.status as 'Active' | 'Suspended',
    assignments: rows.map((a) => ({
      role: a.role as AppRole,
      premisesId: (a.premises_id as string | null) ?? null,
      effectiveFrom: a.effective_from as string,
      effectiveTo: (a.effective_to as string | null) ?? null,
    })),
  }
}

// ---------------------------------------------------------------- reads
export async function listUsers(deps: PeopleDeps, c: Caller): Promise<UserView[]> {
  if (!canSeeStaff(c.access)) throw new PeopleError(403, 'not_permitted')
  const users = await withTenant(deps.sql, c.organizationId, (t) => loadUsers(t))
  return users.filter((u) => canSeeUser(c.access, accessOf(u)))
}

export async function getUser(deps: PeopleDeps, c: Caller, id: string): Promise<UserView> {
  return withTenant(deps.sql, c.organizationId, (t) => visibleUser(t, c, id))
}

// ---------------------------------------------------------------- users
export type NewUser = {
  fullName: string
  email?: string | null | undefined
  staffNumber: string
  password: string
  role: AppRole
  premisesId: string | null
  effectiveFrom?: string | undefined
}

/**
 * Creates a user with their first role and their login. The login is checked first so a bad staff
 * number or password refuses before anything is written. If the login still fails afterwards (a race
 * for the same staff number), the user exists without a login: give one with createLogin.
 */
export async function createUser(deps: PeopleDeps, c: Caller, input: NewUser): Promise<UserView> {
  // Permission first: the login checks may call the breached-password service.
  if (!canSeeStaff(c.access) || !canAssignRole(c.access, input)) throw new PeopleError(403, 'not_permitted')
  const loginDeps = { ...deps.identity, breachedPasswordCheck: deps.breachedPasswordCheck }
  await checkStaffLogin(loginDeps, { organizationId: c.organizationId, staffNumber: input.staffNumber, password: input.password }).catch(identityError)

  const userId = await locked(deps.sql, c, async (t) => {
    const a = await checkAssignment(t, c, input)
    const [u] = await t`insert into users (organization_id, full_name, email) values (${c.organizationId}, ${input.fullName}, ${input.email ?? null}) returning id`
    const id = u!.id as string
    await appendAudit(t, c.organizationId, {
      actorUserId: c.userId,
      actorRole: actingRole(c),
      action: 'user.created',
      entityType: 'user',
      entityId: id,
      after: { fullName: input.fullName, email: input.email ?? null },
    })
    await insertAssignment(t, c, id, a)
    return id
  })
  // The user and role are committed; if the login still fails, say which user to give a login to
  // (POST /users/:id/login) so a retry does not create the user twice.
  await addLogin(deps, c, userId, input).catch((e) => {
    throw e instanceof PeopleError ? new PeopleError(e.status, e.code, { userId }) : e
  })
  return getUser(deps, c, userId)
}

/** Gives an existing user (who has none) a login. */
export async function createLogin(deps: PeopleDeps, c: Caller, id: string, input: { staffNumber: string; password: string }): Promise<UserView> {
  const u = await withTenant(deps.sql, c.organizationId, (t) => manageableUser(t, c, id))
  if (u.login) throw new PeopleError(409, 'login_exists')
  await addLogin(deps, c, id, { ...input, fullName: u.fullName })
  return getUser(deps, c, id)
}

/**
 * The login's holder must change the password at first sign-in: whoever creates it knows it
 * (security review of PR A, decided 6 Dec 2026). The staff email is NOT put on the login: login
 * emails are unique across organizations, so it would reveal or block addresses used elsewhere;
 * the login gets the never-mailed placeholder and the email stays on the user.
 */
async function addLogin(deps: PeopleDeps, c: Caller, userId: string, input: { staffNumber: string; password: string; fullName: string }) {
  const loginDeps = { ...deps.identity, breachedPasswordCheck: deps.breachedPasswordCheck }
  const created = await createStaffLogin(loginDeps, {
    organizationId: c.organizationId,
    userId,
    staffNumber: input.staffNumber,
    name: input.fullName,
    password: input.password,
    passwordChangeRequired: true,
  }).catch(identityError)
  await withTenant(deps.sql, c.organizationId, (t) =>
    appendAudit(t, c.organizationId, { actorUserId: c.userId, actorRole: actingRole(c), action: 'user.login_created', entityType: 'user', entityId: userId, after: { login: created.login } }),
  )
}

export async function updateUser(deps: PeopleDeps, c: Caller, id: string, input: { fullName?: string | undefined; email?: string | null | undefined }): Promise<UserView> {
  await locked(deps.sql, c, async (t) => {
    const u = await manageableUser(t, c, id)
    const after = { fullName: input.fullName ?? u.fullName, email: input.email === undefined ? u.email : input.email }
    await t`update users set full_name = ${after.fullName}, email = ${after.email} where id = ${id}`
    await appendAudit(t, c.organizationId, {
      actorUserId: c.userId,
      actorRole: actingRole(c),
      action: 'user.updated',
      entityType: 'user',
      entityId: id,
      before: { fullName: u.fullName, email: u.email },
      after,
    })
  })
  return getUser(deps, c, id)
}

/** Suspends or reactivates. A suspension applies on the user's next request (the caller hook checks status) and ends their sessions now. */
export async function setUserStatus(deps: PeopleDeps, c: Caller, id: string, status: 'Active' | 'Suspended', reason: string): Promise<UserView> {
  const authUserId = await locked(deps.sql, c, async (t) => {
    const u = await manageableUser(t, c, id)
    if (u.status === status) return null
    if (status === 'Suspended') await keepAnOwner(t, { userId: id })
    else {
      // A suspension an Owner imposed (e.g. during an investigation) is lifted only by an Owner.
      const imposed = await lastAuditEvent(t, c.organizationId, { action: 'user.suspended', entityType: 'user', entityId: id })
      if (!canLiftSuspension(c.access, imposed?.actorRole ?? null)) throw new PeopleError(403, 'suspended_by_owner')
    }
    const [r] = await t`update users set status = ${status} where id = ${id} returning auth_user_id`
    await appendAudit(t, c.organizationId, {
      actorUserId: c.userId,
      actorRole: actingRole(c),
      action: status === 'Suspended' ? 'user.suspended' : 'user.reactivated',
      entityType: 'user',
      entityId: id,
      reason,
      before: { status: u.status },
      after: { status },
    })
    return (r!.auth_user_id as string | null) ?? null
  })
  if (status === 'Suspended' && authUserId) await deps.identity.repo.deleteAllSessions(authUserId)
  return getUser(deps, c, id)
}

// ---------------------------------------------------------------- roles
export async function assignRole(
  deps: PeopleDeps,
  c: Caller,
  userId: string,
  input: { role: AppRole; premisesId: string | null; effectiveFrom?: string | undefined; effectiveTo?: string | null | undefined },
): Promise<Assignment> {
  return locked(deps.sql, c, async (t) => {
    await manageableUser(t, c, userId)
    const a = await checkAssignment(t, c, input)
    return insertAssignment(t, c, userId, a)
  })
}

/**
 * Ends a role: `lastDay` is the last business day it applies (default yesterday, so it stops applying
 * today). Never earlier than yesterday: days already traded keep the roles they had.
 */
export async function endRole(deps: PeopleDeps, c: Caller, assignmentId: string, input: { lastDay?: string | undefined; reason: string }): Promise<Assignment> {
  return locked(deps.sql, c, async (t) => {
    const [r] = await t`select id, user_id, role::text as role, premises_id, effective_from::text as effective_from, effective_to::text as effective_to
      from role_assignments where id = ${assignmentId} for update`
    if (!r) throw new PeopleError(404, 'not_found')
    const before = assignment(r)
    await manageableUser(t, c, r.user_id as string).catch((e) => {
      throw e instanceof PeopleError && e.code === 'user_not_found' ? new PeopleError(404, 'not_found') : e
    })
    if (!canAssignRole(c.access, before)) throw new PeopleError(403, 'not_permitted')
    const now = await today(t)
    if (before.effectiveTo !== null && before.effectiveTo < now) throw new PeopleError(409, 'role_already_ended')
    // Default: today; for a role that has not started yet, the day before it starts (it then never applies).
    const cancelFuture = previousDay(before.effectiveFrom)
    const lastDay = input.lastDay ?? (cancelFuture > earliestLastDay(now) ? cancelFuture : earliestLastDay(now))
    if (lastDay < earliestLastDay(now)) throw new PeopleError(400, 'role_end_in_past')
    if (lastDay < previousDay(before.effectiveFrom)) throw new PeopleError(400, 'role_ends_before_start')
    if (before.role === 'Owner') await keepAnOwner(t, { assignmentId })
    const [u] = await t`update role_assignments set effective_to = ${lastDay}::date where id = ${assignmentId}
      returning id, role::text as role, premises_id, effective_from::text as effective_from, effective_to::text as effective_to`
    const after = assignment(u!)
    await appendAudit(t, c.organizationId, {
      actorUserId: c.userId,
      actorRole: actingRole(c),
      premisesId: after.premisesId,
      action: 'role.ended',
      entityType: 'role_assignment',
      entityId: assignmentId,
      reason: input.reason,
      before,
      after,
    })
    return after
  })
}
