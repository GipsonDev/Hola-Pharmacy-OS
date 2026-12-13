/**
 * Professional credentials (spec §3.3, AC-04; Phase 1 Step 1.5 PR B, decided 6 Dec 2026).
 * App role ≠ professional authority. A credential is recorded Pending verification with evidence, and
 * verified by a Superintendent / PIC holding a valid Pharmacist credential (the Owner only for the
 * first one), never by its holder. Changed details send it back to verification; a suspension is final
 * (record a new credential). Permissions are the pure rules in packages/rules; every change and its
 * audit record are written in one withTenant transaction under a per-organization lock.
 */
import { withTenant, type Sql, type TransactionSql } from '@hola/db'
import type { AppRole, CredentialDesignation, CredentialStatus } from '@hola/domain'
import {
  canApproveRestrictedDispensing,
  canEditCredential,
  canRecordCredential,
  canSeeCredential,
  canSuspendCredential,
  canVerifyCredential,
  credentialIsValid,
  isCredentialVerifier,
  type CredentialFacts,
} from '@hola/rules'
import type { Caller } from '../identity/caller.ts'
import { actorOf, appendAudit, PROFESSIONAL_SENIORITY } from '../audit/service.ts'
import { evidenceForAttachment, readDocument, type DocumentsDeps } from '../documents/service.ts'

export class CredentialError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}

export type CredentialsDeps = DocumentsDeps

export type CredentialView = {
  id: string
  userId: string
  premisesId: string
  designation: CredentialDesignation
  registrationNumber: string
  issuingAuthority: string
  expiry: string
  status: CredentialStatus
  /** Verified and not expired today. */
  valid: boolean
  verifiedBy: string | null
  verifiedAt: string | null
  evidenceDocumentId: string | null
  createdAt: string
}

const ISO = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
const COLUMNS = (t: TransactionSql) => t`
  id, user_id, premises_id, designation, registration_number, issuing_authority, expiry::text as expiry, status, verified_by,
  to_char(verified_at at time zone 'UTC', ${ISO}) as verified_at, evidence_document_id, to_char(created_at at time zone 'UTC', ${ISO}) as created_at`

const view = (r: Record<string, unknown>, today: string): CredentialView => {
  const c = {
    id: r.id as string,
    userId: r.user_id as string,
    premisesId: r.premises_id as string,
    designation: r.designation as CredentialDesignation,
    registrationNumber: r.registration_number as string,
    issuingAuthority: r.issuing_authority as string,
    expiry: r.expiry as string,
    status: r.status as CredentialStatus,
    verifiedBy: (r.verified_by as string | null) ?? null,
    verifiedAt: (r.verified_at as string | null) ?? null,
    evidenceDocumentId: (r.evidence_document_id as string | null) ?? null,
    createdAt: r.created_at as string,
  }
  return { ...c, valid: credentialIsValid(c, today) }
}


async function today(t: TransactionSql): Promise<string> {
  const [r] = await t`select app_business_day()::text as d`
  return r!.d as string
}

function locked<T>(sql: Sql, c: Caller, work: (t: TransactionSql) => Promise<T>): Promise<T> {
  return withTenant(sql, c.organizationId, async (t) => {
    await t`select pg_advisory_xact_lock(hashtextextended(${'credentials:' + c.organizationId}::text, 0::bigint))`
    return work(t)
  })
}

/** The credentials held at a premises, as rule facts with their ids (premises gate, Compliance Register). */
export async function credentialsAtPremises(t: TransactionSql, premisesId: string): Promise<Array<CredentialFacts & { id: string }>> {
  const rows = await t`select id, user_id, premises_id, designation, status, expiry::text as expiry from professional_credentials where premises_id = ${premisesId}`
  return rows.map((r) => ({
    id: r.id as string,
    userId: r.user_id as string,
    premisesId: r.premises_id as string,
    designation: r.designation as CredentialDesignation,
    status: r.status as CredentialStatus,
    expiry: r.expiry as string,
  }))
}

/**
 * The id of the user's own valid Pharmacist credential recorded at `premisesId` (verified, not expired on
 * `today`), the one expiring last, or null. Recorded with a pharmacist's authorization (e.g. a prescription
 * medicine in a range: the credential must be at that premises, as for restricted dispensing).
 */
export async function validPharmacistCredentialId(t: TransactionSql, userId: string, today: string, premisesId: string): Promise<string | null> {
  const [r] = await t`select id from professional_credentials where user_id = ${userId} and premises_id = ${premisesId}
    and designation = 'Pharmacist' and status = 'Verified' and expiry > ${today}::date order by expiry desc, id limit 1`
  return (r?.id as string | undefined) ?? null
}

/** A user's credentials, as rule facts (e.g. whether they verify). */
export function credentialFactsOf(t: TransactionSql, userId: string): Promise<CredentialFacts[]> {
  return factsOf(t, userId)
}

/** A user's credentials, as rule facts. */
async function factsOf(t: TransactionSql, userId: string): Promise<CredentialFacts[]> {
  const rows = await t`select user_id, premises_id, designation, status, expiry::text as expiry from professional_credentials where user_id = ${userId}`
  return rows.map((r) => ({
    userId: r.user_id as string,
    premisesId: r.premises_id as string,
    designation: r.designation as CredentialDesignation,
    status: r.status as CredentialStatus,
    expiry: r.expiry as string,
  }))
}

/**
 * Whether someone other than `exceptUserId` can verify credentials today: an Active user with a current
 * Superintendent / PIC role and a valid Pharmacist credential. While nobody can, the Owner verifies.
 */
async function organizationHasVerifier(t: TransactionSql, exceptUserId: string): Promise<boolean> {
  const [r] = await t`
    select exists (
      select 1 from users u
      join role_assignments ra on ra.user_id = u.id and ra.role = 'Superintendent / PIC'
        and ra.effective_from <= app_business_day() and (ra.effective_to is null or ra.effective_to >= app_business_day())
      join professional_credentials pc on pc.user_id = u.id and pc.designation = 'Pharmacist' and pc.status = 'Verified'
        and pc.expiry > app_business_day()
      where u.status = 'Active' and u.id <> ${exceptUserId}
    ) as yes`
  return r!.yes as boolean
}

/** A credential the caller may see, or 404. */
async function visibleCredential(t: TransactionSql, c: Caller, id: string, lock = false): Promise<CredentialView> {
  const [r] = lock
    ? await t`select ${COLUMNS(t)} from professional_credentials where id = ${id} for update`
    : await t`select ${COLUMNS(t)} from professional_credentials where id = ${id}`
  const day = await today(t)
  const cred = r ? view(r, day) : null
  if (!cred || !canSeeCredential(c.access, await factsOf(t, c.userId), cred, day)) throw new CredentialError(404, 'credential_not_found')
  return cred
}

async function attachable(t: TransactionSql, c: Caller, documentId: string, exceptCredentialId?: string) {
  await evidenceForAttachment(t, c, documentId, 'Credential evidence')
  const [used] = await t`select 1 from professional_credentials where evidence_document_id = ${documentId} and id is distinct from ${exceptCredentialId ?? null}::uuid`
  if (used) throw new CredentialError(409, 'evidence_in_use')
}

function audit(t: TransactionSql, c: Caller, cred: CredentialView, action: string, extra: { before?: unknown; reason?: string } = {}) {
  const { valid: _valid, ...state } = cred
  return appendAudit(t, c.organizationId, {
    ...actorOf(c, PROFESSIONAL_SENIORITY),
    premisesId: cred.premisesId,
    action,
    entityType: 'professional_credential',
    entityId: cred.id,
    reason: extra.reason ?? null,
    before: extra.before,
    after: state,
  })
}

// ---------------------------------------------------------------- reads
export async function listCredentials(deps: CredentialsDeps, c: Caller, filter: { userId?: string | undefined; premisesId?: string | undefined }): Promise<CredentialView[]> {
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const day = await today(t)
    const rows = await t`select ${COLUMNS(t)} from professional_credentials
      where (${filter.userId ?? null}::uuid is null or user_id = ${filter.userId ?? null}::uuid)
        and (${filter.premisesId ?? null}::uuid is null or premises_id = ${filter.premisesId ?? null}::uuid)
      order by created_at, id`
    const mine = await factsOf(t, c.userId)
    return rows.map((r) => view(r, day)).filter((cred) => canSeeCredential(c.access, mine, cred, day))
  })
}

export async function getCredential(deps: CredentialsDeps, c: Caller, id: string): Promise<CredentialView> {
  return withTenant(deps.sql, c.organizationId, (t) => visibleCredential(t, c, id))
}

// ---------------------------------------------------------------- writes
export type NewCredential = {
  userId: string
  premisesId: string
  designation: CredentialDesignation
  registrationNumber: string
  issuingAuthority: string
  expiry: string
  evidenceDocumentId?: string | null | undefined
}

/** Records a credential, Pending verification. */
export async function recordCredential(deps: CredentialsDeps, c: Caller, input: NewCredential): Promise<CredentialView> {
  if (!canRecordCredential(c.access, input)) throw new CredentialError(403, 'not_permitted')
  return locked(deps.sql, c, async (t) => {
    const [u] = await t`select 1 from users where id = ${input.userId}`
    if (!u) throw new CredentialError(404, 'user_not_found')
    const [p] = await t`select 1 from premises where id = ${input.premisesId}`
    if (!p) throw new CredentialError(404, 'premises_not_found')
    if (input.expiry <= (await today(t))) throw new CredentialError(400, 'credential_expired')
    if (input.evidenceDocumentId) await attachable(t, c, input.evidenceDocumentId)
    const [r] = await t`
      insert into professional_credentials (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, expiry, evidence_document_id)
      values (${c.organizationId}, ${input.userId}, ${input.premisesId}, ${input.designation}, ${input.registrationNumber}, ${input.issuingAuthority},
              ${input.expiry}::date, ${input.evidenceDocumentId ?? null})
      returning ${COLUMNS(t)}`
    const cred = view(r!, await today(t))
    await audit(t, c, cred, 'credential.recorded')
    return cred
  })
}

export type CredentialChange = {
  designation?: CredentialDesignation | undefined
  registrationNumber?: string | undefined
  issuingAuthority?: string | undefined
  expiry?: string | undefined
  evidenceDocumentId?: string | undefined
}

/** Edits a credential's details. A Verified credential goes back to Pending verification (0012 trigger). */
export async function updateCredential(deps: CredentialsDeps, c: Caller, id: string, input: CredentialChange): Promise<CredentialView> {
  return locked(deps.sql, c, async (t) => {
    const before = await visibleCredential(t, c, id, true)
    if (before.status === 'Suspended') throw new CredentialError(409, 'credential_suspended')
    if (!canEditCredential(c.access, before)) throw new CredentialError(403, before.status === 'Verified' ? 'credential_verified_holder_only' : 'not_permitted')
    if (input.expiry !== undefined && input.expiry <= (await today(t))) throw new CredentialError(400, 'credential_expired')
    if (input.evidenceDocumentId !== undefined && input.evidenceDocumentId !== before.evidenceDocumentId) await attachable(t, c, input.evidenceDocumentId, id)
    const [r] = await t`
      update professional_credentials set
        designation = ${input.designation ?? before.designation},
        registration_number = ${input.registrationNumber ?? before.registrationNumber},
        issuing_authority = ${input.issuingAuthority ?? before.issuingAuthority},
        expiry = ${input.expiry ?? before.expiry}::date,
        evidence_document_id = ${input.evidenceDocumentId ?? before.evidenceDocumentId}
      where id = ${id}
      returning ${COLUMNS(t)}`
    const after = view(r!, await today(t))
    const { valid: _v, ...beforeState } = before
    await audit(t, c, after, 'credential.updated', { before: beforeState })
    return after
  })
}

/** What the verifier saw: verification applies only if the credential still matches it exactly. */
export type SeenCredential = Pick<CredentialView, 'designation' | 'registrationNumber' | 'issuingAuthority' | 'expiry'> & { evidenceDocumentId: string }

/**
 * Verifies a credential as the verifier saw it. The holder may edit a Pending credential at any time, so
 * the verifier sends the details and evidence they checked, and a credential that changed since is
 * refused (security review of PR B): a verifier's name is never put on details they did not see.
 */
export async function verifyCredential(deps: CredentialsDeps, c: Caller, id: string, seen: SeenCredential): Promise<CredentialView> {
  return locked(deps.sql, c, async (t) => {
    const before = await visibleCredential(t, c, id, true)
    if (before.userId === c.userId) throw new CredentialError(403, 'cannot_verify_own')
    const day = await today(t)
    const allowed = canVerifyCredential(c.access, await factsOf(t, c.userId), { holderUserId: before.userId, organizationHasVerifier: await organizationHasVerifier(t, before.userId) }, day)
    if (!allowed) throw new CredentialError(403, 'not_permitted')
    if (before.status === 'Suspended') throw new CredentialError(409, 'credential_suspended')
    if (before.status !== 'Pending verification') throw new CredentialError(409, 'credential_not_pending')
    if (!before.evidenceDocumentId) throw new CredentialError(400, 'evidence_required')
    const unchanged =
      before.designation === seen.designation &&
      before.registrationNumber === seen.registrationNumber &&
      before.issuingAuthority === seen.issuingAuthority &&
      before.expiry === seen.expiry &&
      before.evidenceDocumentId === seen.evidenceDocumentId
    if (!unchanged) throw new CredentialError(409, 'credential_changed')
    if (before.expiry <= day) throw new CredentialError(400, 'credential_expired')
    const [r] = await t`update professional_credentials set status = 'Verified', verified_by = ${c.userId} where id = ${id} returning ${COLUMNS(t)}`
    const after = view(r!, day)
    await audit(t, c, after, 'credential.verified', { before: { status: before.status } })
    return after
  })
}

/** Suspends a credential: it stops counting at once (dispensing authority, premises gate). Final. */
export async function suspendCredential(deps: CredentialsDeps, c: Caller, id: string, reason: string): Promise<CredentialView> {
  return locked(deps.sql, c, async (t) => {
    const before = await visibleCredential(t, c, id, true)
    if (!canSuspendCredential(c.access, await factsOf(t, c.userId), await today(t))) throw new CredentialError(403, 'not_permitted')
    if (before.status === 'Suspended') return before
    const [r] = await t`update professional_credentials set status = 'Suspended' where id = ${id} returning ${COLUMNS(t)}`
    const after = view(r!, await today(t))
    await audit(t, c, after, 'credential.suspended', { before: { status: before.status }, reason })
    return after
  })
}

/** The evidence file, for those who may see the credential. Each viewing is audited. */
export async function credentialEvidence(deps: CredentialsDeps, c: Caller, id: string) {
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const cred = await visibleCredential(t, c, id)
    if (!cred.evidenceDocumentId) throw new CredentialError(404, 'document_not_found')
    const file = await readDocument(deps, t, cred.evidenceDocumentId)
    await appendAudit(t, c.organizationId, {
      ...actorOf(c, PROFESSIONAL_SENIORITY),
      premisesId: cred.premisesId,
      action: 'credential.evidence_viewed',
      entityType: 'professional_credential',
      entityId: cred.id,
    })
    return file
  })
}

/** What the caller's credentials allow today (AC-04): restricted dispensing at a premises, verifying credentials. */
export async function myAuthority(deps: CredentialsDeps, c: Caller, premisesId: string) {
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const day = await today(t)
    const facts = await factsOf(t, c.userId)
    return {
      premisesId,
      restrictedDispensing: canApproveRestrictedDispensing(c.access, facts, premisesId, day),
      verifiesCredentials: isCredentialVerifier(c.access, facts, day),
    }
  })
}
