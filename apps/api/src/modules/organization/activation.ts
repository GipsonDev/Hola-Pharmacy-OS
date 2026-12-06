/**
 * Premises activation and the Compliance Register (spec §4.3, AC-03; Phase 1 Step 1.6, decided 6 Dec 2026).
 * The readiness checklist is the premises gate itself (premisesActivationChecklist in packages/rules), so
 * what the screen shows, what switching selling on requires, the counter and sync replay all agree.
 * Every change and its audit record are written in one withTenant transaction under a per-premises lock;
 * migration 0014 enforces the same conditions in the database.
 */
import { withTenant, type Sql, type TransactionSql } from '@hola/db'
import type { Lang, ObligationKind, Premises } from '@hola/domain'
import { errorMessage } from '@hola/domain'
import {
  canAttachLicenceEvidence,
  canManageObligations,
  canNamePic,
  canSuspendLicence,
  canSwitchSelling,
  canVerifyLicence,
  canViewPremises,
  expiryReminders,
  isCredentialVerifier,
  obligationState,
  premisesActivationChecklist,
  sellingBlockers,
  type ExpiryReminder,
  type ObligationState,
  type ReadinessCode,
  type ReadinessKey,
} from '@hola/rules'
import type { Caller } from '../identity/caller.ts'
import { appendAudit } from '../audit/service.ts'
import { credentialFactsOf, credentialsAtPremises } from '../credentials/service.ts'
import { evidenceForAttachment, readDocument, uploadEvidence, type DocumentsDeps } from '../documents/service.ts'
import { picCandidate, picFacts } from '../people/service.ts'
import { actingRole, OrgError, PREMISES_COLS, premises as premisesView, type PremisesView } from './service.ts'

export type ActivationDeps = DocumentsDeps

async function today(t: TransactionSql): Promise<string> {
  const [r] = await t`select app_business_day()::text as d`
  return r!.d as string
}

/** One transaction per change, holding the premises row. */
function locked<T>(sql: Sql, c: Caller, premisesId: string, work: (t: TransactionSql, p: PremisesView) => Promise<T>): Promise<T> {
  return withTenant(sql, c.organizationId, async (t) => {
    const [r] = await t.unsafe(`select ${PREMISES_COLS} from premises where id = $1 for update`, [premisesId])
    if (!r) throw new OrgError(404, 'not_found')
    return work(t, premisesView(r))
  })
}

async function load(t: TransactionSql, premisesId: string): Promise<PremisesView> {
  const [r] = await t.unsafe(`select ${PREMISES_COLS} from premises where id = $1`, [premisesId])
  if (!r) throw new OrgError(404, 'not_found')
  return premisesView(r)
}

const gateView = (p: PremisesView, organizationId: string): Premises => ({
  id: p.id,
  organizationId,
  name: p.name,
  code: p.code,
  category: p.category,
  status: p.status,
  licenceStatus: p.licenceStatus,
  licenceExpiry: p.licenceExpiry,
  picAssignment: p.picAssignment,
  picUserId: p.picUserId,
  sellingEnabled: p.sellingEnabled,
})

/** The named PIC as they are now (status, roles), for the gate; null when none is named. */
const picOf = (t: TransactionSql, p: PremisesView) => (p.picUserId ? picFacts(t, p.picUserId) : Promise.resolve(null))

/** Whether the caller is a credential verifier today (they may see and verify any premises' licence). */
async function verifier(t: TransactionSql, c: Caller): Promise<boolean> {
  return isCredentialVerifier(c.access, await credentialFactsOf(t, c.userId), await today(t))
}

function audit(t: TransactionSql, c: Caller, p: PremisesView, action: string, extra: { before?: unknown; after?: unknown; reason?: string } = {}) {
  return appendAudit(t, c.organizationId, {
    actorUserId: c.userId,
    actorRole: actingRole(c),
    premisesId: p.id,
    action,
    entityType: 'premises',
    entityId: p.id,
    reason: extra.reason ?? null,
    before: extra.before,
    after: extra.after,
  })
}

// ---------------------------------------------------------------- readiness
/** What to do to make an item ready (the screen links each to its action). */
export type ReadinessFix = 'attach_licence_evidence' | 'verify_licence' | 'renew_licence' | 'name_pic' | 'verify_pic_credential' | 'enable_selling'

export type Readiness = {
  premisesId: string
  ready: boolean
  sellingEnabled: boolean
  items: Array<{ key: ReadinessKey; ready: boolean; code: ReadinessCode | null; message: string | null; fix: ReadinessFix | null }>
  /** Why selling cannot be switched on now (empty when it can). */
  sellingBlockers: Array<{ code: string; message: string }>
}

function fixFor(code: ReadinessCode | null, p: PremisesView): ReadinessFix | null {
  switch (code) {
    case 'licence_not_verified':
      return p.licenceEvidenceDocumentId ? 'verify_licence' : 'attach_licence_evidence'
    case 'licence_expired':
      return 'renew_licence'
    case 'pic_not_named':
    case 'pic_not_in_post':
      return 'name_pic'
    case 'pic_credential_missing':
      return p.picUserId ? 'verify_pic_credential' : 'name_pic'
    case 'selling_disabled':
      return 'enable_selling'
    default:
      return null
  }
}

/** The activation checklist (AC-03): who may see the premises, or any credential verifier. */
export async function readiness(sql: Sql, c: Caller, premisesId: string, lang: Lang): Promise<Readiness> {
  return withTenant(sql, c.organizationId, async (t) => {
    const p = await load(t, premisesId)
    if (!canViewPremises(c.access, p.id) && !(await verifier(t, c))) throw new OrgError(403, 'not_permitted')
    const gate = gateView(p, c.organizationId)
    const creds = await credentialsAtPremises(t, p.id)
    const pic = await picOf(t, p)
    const now = new Date()
    const items = premisesActivationChecklist(gate, creds, pic, now).map((i) => ({
      key: i.key,
      ready: i.ready,
      code: i.code,
      message: i.code ? errorMessage(i.code, lang) : null,
      fix: fixFor(i.code, p),
    }))
    return {
      premisesId: p.id,
      ready: items.every((i) => i.ready) && p.status === 'Active',
      sellingEnabled: p.sellingEnabled,
      items,
      sellingBlockers: sellingBlockers(gate, creds, pic, now).map((code) => ({ code, message: errorMessage(code, lang) })),
    }
  })
}

// ---------------------------------------------------------------- licence
/**
 * Licence evidence: checked BEFORE the upload (permission), stored, then attached. The licence goes to
 * Pending verification (a verified licence with new evidence needs verifying again).
 */
export async function attachLicenceEvidence(deps: ActivationDeps, c: Caller, premisesId: string, declaredType: string, bytes: Buffer): Promise<PremisesView> {
  await withTenant(deps.sql, c.organizationId, async (t) => {
    await load(t, premisesId)
    if (!canAttachLicenceEvidence(c.access, premisesId)) throw new OrgError(403, 'not_permitted')
  })
  const doc = await uploadEvidence(deps, c, 'Licence evidence', declaredType, bytes)
  return locked(deps.sql, c, premisesId, async (t, before) => {
    await evidenceForAttachment(t, c, doc.id, 'Licence evidence')
    const [r] = await t.unsafe(
      `update premises set licence_evidence_document_id = $2, licence_status = 'Pending verification' where id = $1 returning ${PREMISES_COLS}`,
      [premisesId, doc.id],
    )
    const after = premisesView(r!)
    await audit(t, c, after, 'premises.licence_evidence_attached', {
      before: { licenceStatus: before.licenceStatus, evidence: before.licenceEvidenceDocumentId, sellingEnabled: before.sellingEnabled },
      after: { licenceStatus: after.licenceStatus, evidence: doc.id, sellingEnabled: after.sellingEnabled },
    })
    return after
  })
}

/** The licence evidence file: an Owner, the premises' GM or PIC, or a credential verifier. Audited. */
export async function licenceEvidence(deps: ActivationDeps, c: Caller, premisesId: string) {
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const p = await load(t, premisesId)
    const allowed =
      canAttachLicenceEvidence(c.access, p.id) ||
      c.access.assignments.some((a) => a.role === 'Superintendent / PIC' && a.premisesId === p.id) ||
      (await verifier(t, c))
    if (!allowed) throw new OrgError(403, 'not_permitted')
    if (!p.licenceEvidenceDocumentId) throw new OrgError(404, 'document_not_found')
    const file = await readDocument(deps, t, p.licenceEvidenceDocumentId)
    await audit(t, c, p, 'premises.licence_evidence_viewed')
    return file
  })
}

export type SeenLicence = { licenceNumber: string; licenceExpiry: string; evidenceDocumentId: string }

/**
 * Verifies the licence as the verifier saw it (number, expiry, evidence): a licence changed since is
 * refused. A credential verifier, never the premises' named PIC (decided 6 Dec 2026).
 */
export async function verifyLicence(sql: Sql, c: Caller, premisesId: string, seen: SeenLicence): Promise<PremisesView> {
  return locked(sql, c, premisesId, async (t, before) => {
    const day = await today(t)
    if (!canVerifyLicence(c.access, await credentialFactsOf(t, c.userId), before, day)) throw new OrgError(403, 'not_permitted')
    if (before.licenceStatus !== 'Pending verification') throw new OrgError(409, 'licence_not_pending')
    if (!before.licenceEvidenceDocumentId) throw new OrgError(400, 'evidence_required')
    if (!before.licenceNumber || !before.licenceExpiry) throw new OrgError(400, 'licence_details_missing')
    if (before.licenceNumber !== seen.licenceNumber || before.licenceExpiry !== seen.licenceExpiry || before.licenceEvidenceDocumentId !== seen.evidenceDocumentId)
      throw new OrgError(409, 'licence_changed')
    if (before.licenceExpiry <= day) throw new OrgError(400, 'licence_expired')
    const [r] = await t.unsafe(`update premises set licence_status = 'Verified', licence_verified_by = $2 where id = $1 returning ${PREMISES_COLS}`, [premisesId, c.userId])
    const after = premisesView(r!)
    await audit(t, c, after, 'premises.licence_verified', {
      before: { licenceStatus: before.licenceStatus },
      after: { licenceStatus: after.licenceStatus, licenceNumber: after.licenceNumber, licenceExpiry: after.licenceExpiry, evidence: after.licenceEvidenceDocumentId },
    })
    return after
  })
}

/** Marks the licence expired or suspended; selling stops at once. An Owner or a credential verifier. */
export async function suspendLicence(sql: Sql, c: Caller, premisesId: string, reason: string): Promise<PremisesView> {
  return locked(sql, c, premisesId, async (t, before) => {
    if (!canSuspendLicence(c.access, await credentialFactsOf(t, c.userId), await today(t))) throw new OrgError(403, 'not_permitted')
    if (before.licenceStatus === 'Expired / suspended') return before
    const [r] = await t.unsafe(
      `update premises set licence_status = 'Expired / suspended', selling_enabled = false,
         selling_changed_by = case when selling_enabled then $2::uuid else selling_changed_by end
       where id = $1 returning ${PREMISES_COLS}`,
      [premisesId, c.userId],
    )
    const after = premisesView(r!)
    await audit(t, c, after, 'premises.licence_suspended', {
      reason,
      before: { licenceStatus: before.licenceStatus, sellingEnabled: before.sellingEnabled },
      after: { licenceStatus: after.licenceStatus, sellingEnabled: after.sellingEnabled },
    })
    return after
  })
}

// ---------------------------------------------------------------- PIC and selling
/** Names the PIC: an Owner; the user holds the Superintendent / PIC role here. Selling stops until switched on again. */
export async function namePic(sql: Sql, c: Caller, premisesId: string, userId: string): Promise<PremisesView> {
  if (!canNamePic(c.access)) throw new OrgError(403, 'not_permitted')
  return locked(sql, c, premisesId, async (t, before) => {
    if (before.picUserId === userId) return before
    const candidate = await picCandidate(t, userId, premisesId)
    if (!candidate) throw new OrgError(409, 'pic_role_required')
    const [r] = await t.unsafe(`update premises set pic_user_id = $2, pic_assignment = $3 where id = $1 returning ${PREMISES_COLS}`, [
      premisesId,
      userId,
      candidate.fullName,
    ])
    const after = premisesView(r!)
    await audit(t, c, after, 'premises.pic_named', {
      before: { picUserId: before.picUserId, sellingEnabled: before.sellingEnabled },
      after: { picUserId: after.picUserId, sellingEnabled: after.sellingEnabled },
    })
    return after
  })
}

/** Switches selling on (AC-03): an Owner or the premises' GM, only when nothing blocks it; refused with the reasons. */
export async function enableSelling(sql: Sql, c: Caller, premisesId: string, lang: Lang): Promise<PremisesView> {
  return locked(sql, c, premisesId, async (t, before) => {
    if (!canSwitchSelling(c.access, premisesId)) throw new OrgError(403, 'not_permitted')
    if (before.sellingEnabled) return before
    const blockers = sellingBlockers(gateView(before, c.organizationId), await credentialsAtPremises(t, premisesId), await picOf(t, before), new Date())
    if (blockers.length)
      throw new OrgError(409, 'premises_not_ready', { reasons: blockers.map((code) => ({ code, message: errorMessage(code, lang) })) })
    const [r] = await t.unsafe(`update premises set selling_enabled = true, selling_changed_by = $2 where id = $1 returning ${PREMISES_COLS}`, [premisesId, c.userId])
    const after = premisesView(r!)
    await audit(t, c, after, 'premises.selling_enabled', { before: { sellingEnabled: false }, after: { sellingEnabled: true } })
    return after
  })
}

/** Switches selling off: an Owner or the premises' GM, with a reason. */
export async function disableSelling(sql: Sql, c: Caller, premisesId: string, reason: string): Promise<PremisesView> {
  return locked(sql, c, premisesId, async (t, before) => {
    if (!canSwitchSelling(c.access, premisesId)) throw new OrgError(403, 'not_permitted')
    if (!before.sellingEnabled) return before
    const [r] = await t.unsafe(`update premises set selling_enabled = false, selling_changed_by = $2 where id = $1 returning ${PREMISES_COLS}`, [premisesId, c.userId])
    const after = premisesView(r!)
    await audit(t, c, after, 'premises.selling_disabled', { reason, before: { sellingEnabled: true }, after: { sellingEnabled: false } })
    return after
  })
}

// ---------------------------------------------------------------- Compliance Register
export type Obligation = {
  id: string
  premisesId: string
  kind: ObligationKind
  title: string
  dueOn: string
  status: 'Open' | 'Done'
  state: ObligationState
  note: string | null
  completedBy: string | null
  completedAt: string | null
}

const OBLIGATION_COLS = (t: TransactionSql) => t`
  id, premises_id, kind, title, due_on::text as due_on, status, note, completed_by,
  to_char(completed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as completed_at`

const obligation = (r: Record<string, unknown>, day: string): Obligation => {
  const status = r.status as 'Open' | 'Done'
  const dueOn = r.due_on as string
  return {
    id: r.id as string,
    premisesId: r.premises_id as string,
    kind: r.kind as ObligationKind,
    title: r.title as string,
    dueOn,
    status,
    state: obligationState({ status, dueOn }, day),
    note: (r.note as string | null) ?? null,
    completedBy: (r.completed_by as string | null) ?? null,
    completedAt: (r.completed_at as string | null) ?? null,
  }
}

/** The register: recorded obligations, and automatic reminders for licence and credential expiry. */
export async function complianceRegister(
  sql: Sql,
  c: Caller,
  premisesId: string,
): Promise<{ obligations: Obligation[]; reminders: Array<ExpiryReminder & { state: ObligationState }> }> {
  return withTenant(sql, c.organizationId, async (t) => {
    const p = await load(t, premisesId)
    if (!canManageObligations(c.access, premisesId)) throw new OrgError(403, 'not_permitted')
    const day = await today(t)
    const rows = await t`select ${OBLIGATION_COLS(t)} from compliance_obligations where premises_id = ${premisesId} order by status, due_on, id`
    const reminders = expiryReminders(p, await credentialsAtPremises(t, premisesId), day).map((r) => ({
      ...r,
      state: obligationState({ status: 'Open', dueOn: r.dueOn }, day),
    }))
    return { obligations: rows.map((r) => obligation(r, day)), reminders }
  })
}

export async function addObligation(sql: Sql, c: Caller, premisesId: string, input: { kind: ObligationKind; title: string; dueOn: string }): Promise<Obligation> {
  return withTenant(sql, c.organizationId, async (t) => {
    const p = await load(t, premisesId)
    if (!canManageObligations(c.access, premisesId)) throw new OrgError(403, 'not_permitted')
    const [r] = await t`
      insert into compliance_obligations (organization_id, premises_id, kind, title, due_on, created_by)
      values (${c.organizationId}, ${premisesId}, ${input.kind}, ${input.title}, ${input.dueOn}::date, ${c.userId})
      returning ${OBLIGATION_COLS(t)}`
    const created = obligation(r!, await today(t))
    await appendAudit(t, c.organizationId, {
      actorUserId: c.userId,
      actorRole: actingRole(c),
      premisesId: p.id,
      action: 'compliance_obligation.added',
      entityType: 'compliance_obligation',
      entityId: created.id,
      after: { kind: created.kind, title: created.title, dueOn: created.dueOn },
    })
    return created
  })
}

/** Completes an obligation (once). */
export async function completeObligation(sql: Sql, c: Caller, obligationId: string, input: { note?: string | undefined }): Promise<Obligation> {
  return withTenant(sql, c.organizationId, async (t) => {
    const [r0] = await t`select ${OBLIGATION_COLS(t)} from compliance_obligations where id = ${obligationId} for update`
    if (!r0) throw new OrgError(404, 'obligation_not_found')
    const day = await today(t)
    const before = obligation(r0, day)
    if (!canManageObligations(c.access, before.premisesId)) throw new OrgError(404, 'obligation_not_found')
    if (before.status === 'Done') throw new OrgError(409, 'obligation_done')
    const [r] = await t`
      update compliance_obligations set status = 'Done', completed_by = ${c.userId}, note = ${input.note ?? null}
      where id = ${obligationId} returning ${OBLIGATION_COLS(t)}`
    const after = obligation(r!, day)
    await appendAudit(t, c.organizationId, {
      actorUserId: c.userId,
      actorRole: actingRole(c),
      premisesId: after.premisesId,
      action: 'compliance_obligation.completed',
      entityType: 'compliance_obligation',
      entityId: after.id,
      before: { status: before.status },
      after: { status: after.status, note: after.note },
    })
    return after
  })
}
