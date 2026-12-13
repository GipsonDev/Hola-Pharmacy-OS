/**
 * Regulatory rule versions: which premises types may sell a product, whether it needs a prescription, whether
 * it is controlled, and the source of that classification (spec §3.2, §3.4; Phase 2 Step 2.2; AC-05, AC-06;
 * decided 8 Dec 2026). Who may move a version is packages/rules ruleVersionMoves; what a version must say is
 * ruleVersionProblems; which version applies on a day is ruleVersionInForce. Migration 0020 holds the shape
 * even if a check is skipped here. Every change and its audit record are written in one transaction.
 */
import type { TransactionSql } from '@hola/db'
import type { PremisesCategory, RuleVersion, RuleVersionStatus } from '@hola/domain'
import { overriddenScheduledVersion, productEligibility, ruleVersionInForce, ruleVersionMoves, ruleVersionProblems, type CatalogueActor, type Eligibility } from '@hola/rules'
import type { Caller } from '../identity/caller.ts'
import { actorOf, appendAudit, PROFESSIONAL_SENIORITY } from '../audit/service.ts'
import { getPremises, OrgError } from '../organization/service.ts'
import { packPricesNow, stocks } from './pricing.ts'
import { CatalogueError, loadProduct, rightsOf, tenant, type CatalogueDeps } from './service.ts'

export type RuleVersionContent = {
  permittedCategories: PremisesCategory[]
  prescriptionRequired: boolean
  controlled: boolean
  sourceReference: string
  sourceAuthority: string | null
  /** YYYY-MM-DD */
  sourceCheckedOn: string | null
  /** YYYY-MM-DD */
  effectiveFrom: string
  /** YYYY-MM-DD, the first day it no longer applies */
  effectiveTo: string | null
}

export type RuleVersionView = RuleVersionContent & {
  id: string
  productId: string
  version: number
  status: RuleVersionStatus
  /** The product is demo data: the version is never approved. */
  demo: boolean
  /** Moves on with every change; moves and edits name the revision they looked at. */
  revision: number
  createdBy: string | null
  createdAt: string
  updatedAt: string
  submittedBy: string | null
  submittedAt: string | null
  approvedBy: string | null
  approvedAt: string | null
  suspendedBy: string | null
  suspendedAt: string | null
  allowed: { edit: boolean; moves: RuleVersionStatus[] }
}

export type RuleVersionList = {
  /** Newest first. */
  versions: RuleVersionView[]
  /** The version in force today (approved or suspended), or null: then the product is not sellable. */
  inForceId: string | null
  /** Today's business day (Africa/Dar_es_Salaam). */
  today: string
}

const ISO = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
const COLUMNS = (t: TransactionSql) => t`
  id, product_id, version, status, permitted_categories::text[] as permitted_categories, prescription_required, controlled,
  source_reference, source_authority, source_checked_on::text as source_checked_on, effective_from::text as effective_from,
  effective_to::text as effective_to, demo, revision, created_by, to_char(created_at at time zone 'UTC', ${ISO}) as created_at,
  to_char(updated_at at time zone 'UTC', ${ISO}) as updated_at, submitted_by, to_char(submitted_at at time zone 'UTC', ${ISO}) as submitted_at,
  approved_by, to_char(approved_at at time zone 'UTC', ${ISO}) as approved_at, suspended_by,
  to_char(suspended_at at time zone 'UTC', ${ISO}) as suspended_at`

type Row = Omit<RuleVersionView, 'allowed'>
const rowView = (r: Record<string, unknown>): Row => ({
  id: r.id as string,
  productId: r.product_id as string,
  version: r.version as number,
  status: r.status as RuleVersionStatus,
  permittedCategories: r.permitted_categories as PremisesCategory[],
  prescriptionRequired: r.prescription_required as boolean,
  controlled: r.controlled as boolean,
  sourceReference: r.source_reference as string,
  sourceAuthority: (r.source_authority as string | null) ?? null,
  sourceCheckedOn: (r.source_checked_on as string | null) ?? null,
  effectiveFrom: r.effective_from as string,
  effectiveTo: (r.effective_to as string | null) ?? null,
  demo: r.demo as boolean,
  revision: r.revision as number,
  createdBy: (r.created_by as string | null) ?? null,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
  submittedBy: (r.submitted_by as string | null) ?? null,
  submittedAt: (r.submitted_at as string | null) ?? null,
  approvedBy: (r.approved_by as string | null) ?? null,
  approvedAt: (r.approved_at as string | null) ?? null,
  suspendedBy: (r.suspended_by as string | null) ?? null,
  suspendedAt: (r.suspended_at as string | null) ?? null,
})

const view = (r: Row, rights: CatalogueActor): RuleVersionView => ({
  ...r,
  allowed: { edit: rights.edit && r.status === 'Draft', moves: ruleVersionMoves(r.status, rights, { demo: r.demo }) },
})

const asRule = (r: Row): RuleVersion => ({
  id: r.id,
  productId: r.productId,
  version: r.version,
  status: r.status,
  permittedCategories: r.permittedCategories,
  prescriptionRequired: r.prescriptionRequired,
  controlled: r.controlled,
  effectiveFrom: r.effectiveFrom,
  effectiveTo: r.effectiveTo,
})

async function today(t: TransactionSql): Promise<string> {
  const [d] = await t`select app_business_day()::text as d`
  return d!.d as string
}

async function versionsOf(t: TransactionSql, productId: string): Promise<Row[]> {
  const rows = await t`select ${COLUMNS(t)} from regulatory_rule_versions where product_id = ${productId} order by version desc`
  return rows.map(rowView)
}

/** The rule versions of several products, for checks that need the version in force (Step 2.3 range warnings). */
export async function ruleVersionsOf(t: TransactionSql, productIds: ReadonlyArray<string>): Promise<RuleVersion[]> {
  if (productIds.length === 0) return []
  const rows = await t`select ${COLUMNS(t)} from regulatory_rule_versions where product_id = any(${productIds as string[]}::uuid[])`
  return rows.map(rowView).map(asRule)
}

async function loadVersion(t: TransactionSql, productId: string, id: string, lock = false): Promise<Row> {
  const [r] = lock
    ? await t`select ${COLUMNS(t)} from regulatory_rule_versions where id = ${id} and product_id = ${productId} for update`
    : await t`select ${COLUMNS(t)} from regulatory_rule_versions where id = ${id} and product_id = ${productId}`
  if (!r) throw new CatalogueError(404, 'rule_version_not_found')
  return rowView(r)
}

function check(content: RuleVersionContent, day: string, stage: 'draft' | 'review' = 'draft') {
  const problem = ruleVersionProblems(content, day, stage)[0]
  if (problem) throw new CatalogueError(400, problem)
}

function audit(t: TransactionSql, c: Caller, r: Row, action: string, extra: { before?: unknown; reason?: string | null } = {}) {
  return appendAudit(t, c.organizationId, {
    ...actorOf(c, PROFESSIONAL_SENIORITY),
    action,
    entityType: 'regulatory_rule_version',
    entityId: r.id,
    reason: extra.reason ?? null,
    before: extra.before,
    after: r,
  })
}

// ---------------------------------------------------------------- reads

/** A product's rule versions, newest first, with the one in force today. Every signed-in staff member reads. */
export async function listRuleVersions(deps: CatalogueDeps, c: Caller, productId: string): Promise<RuleVersionList> {
  return tenant(deps, c, async (t) => {
    await loadProduct(t, productId)
    const rights = await rightsOf(t, c)
    const rows = await versionsOf(t, productId)
    const day = await today(t)
    const inForce = ruleVersionInForce(rows.map(asRule), productId, new Date(`${day}T12:00:00+03:00`))
    return { versions: rows.map((r) => view(r, rights)), inForceId: inForce?.id ?? null, today: day }
  })
}

export type EligibilityView = Eligibility & {
  ruleVersionId: string | null
  productLifecycle: string
  premisesCategory: PremisesCategory
  at: string
  /** The premises stocks the product (Step 2.3). */
  inAssortment: boolean
  /** The rule version number under which the pharmacist in charge authorized it in this range, or null (AC-31). */
  rangeAuthorizedVersion: number | null
  /** That authorization is under the rule version in force now, so it counts for a sale today (AC-31). */
  rangeAuthorized: boolean
  /** Today's price of each pack in use at this premises; a pack without one is not sold (Step 2.3). */
  prices: Awaited<ReturnType<typeof packPricesNow>>
}

/**
 * Whether a product may be sold at a premises now (productEligibility: Active in the catalogue, stocked by the
 * premises, then the rule version in force for the premises type), with today's price of each pack. The answer names the rule version a sale must record (AC-05).
 * Stock, price and batch checks come after (Steps 2.3–2.5). The caller must be able to view the premises.
 */
export async function eligibilityNow(deps: CatalogueDeps, c: Caller, productId: string, premisesId: string): Promise<EligibilityView> {
  let category: PremisesCategory
  try {
    category = (await getPremises(deps.sql, c, premisesId)).category
  } catch (e) {
    if (e instanceof OrgError) throw new CatalogueError(e.status, e.status === 404 ? 'premises_not_found' : 'not_permitted')
    throw e
  }
  return tenant(deps, c, async (t) => {
    const product = await loadProduct(t, productId)
    const rows = await versionsOf(t, productId)
    const at = new Date()
    const { inAssortment, rangeAuthorizedVersion } = await stocks(t, premisesId, productId)
    const ruleVersions = rows.map(asRule)
    const result = productEligibility({
      productId,
      productLifecycle: product.lifecycle,
      premises: { category },
      inAssortment,
      rangeAuthorizedVersion,
      ruleVersions,
      online: true,
      at,
    })
    const used = 'ruleVersion' in result ? (rows.find((r) => r.version === result.ruleVersion)?.id ?? null) : null
    const rangeAuthorized = rangeAuthorizedVersion !== null && rangeAuthorizedVersion === ruleVersionInForce(ruleVersions, productId, at)?.version
    return {
      ...result,
      ruleVersionId: used,
      productLifecycle: product.lifecycle,
      premisesCategory: category,
      at: at.toISOString(),
      inAssortment,
      rangeAuthorizedVersion,
      rangeAuthorized,
      prices: await packPricesNow(t, premisesId, productId),
    }
  })
}

// ---------------------------------------------------------------- changes

/** Drafts a new version (the Owner or a pharmacist approver). */
export async function createRuleVersion(deps: CatalogueDeps, c: Caller, productId: string, content: RuleVersionContent): Promise<RuleVersionView> {
  return tenant(deps, c, async (t) => {
    const rights = await rightsOf(t, c)
    const product = await loadProduct(t, productId)
    if (!rights.edit) throw new CatalogueError(403, 'not_permitted')
    if (product.lifecycle === 'Withdrawn') throw new CatalogueError(409, 'product_withdrawn')
    check(content, await today(t))
    const [r] = await t`
      insert into regulatory_rule_versions (organization_id, product_id, permitted_categories, prescription_required, controlled,
        source_reference, source_authority, source_checked_on, effective_from, effective_to, created_by)
      values (${c.organizationId}, ${productId}, ${content.permittedCategories}::premises_category[], ${content.prescriptionRequired},
        ${content.controlled}, ${content.sourceReference}, ${content.sourceAuthority}, ${content.sourceCheckedOn}, ${content.effectiveFrom},
        ${content.effectiveTo}, ${c.userId})
      returning id`
    const after = await loadVersion(t, productId, r!.id as string)
    await audit(t, c, after, 'catalogue.rule_version_drafted')
    return view(after, rights)
  })
}

const CONTENT_KEYS = [
  'permittedCategories',
  'prescriptionRequired',
  'controlled',
  'sourceReference',
  'sourceAuthority',
  'sourceCheckedOn',
  'effectiveFrom',
  'effectiveTo',
] as const satisfies ReadonlyArray<keyof RuleVersionContent>
export type RuleVersionChange = { [K in keyof RuleVersionContent]?: RuleVersionContent[K] | undefined } & { revision: number }

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** Edits a Draft. The caller names the revision they looked at: a version changed since is refused. */
export async function updateRuleVersion(deps: CatalogueDeps, c: Caller, productId: string, id: string, change: RuleVersionChange): Promise<RuleVersionView> {
  return tenant(deps, c, async (t) => {
    const rights = await rightsOf(t, c)
    const before = await loadVersion(t, productId, id, true)
    if (!rights.edit) throw new CatalogueError(403, 'not_permitted')
    if (before.status !== 'Draft') throw new CatalogueError(409, 'rule_version_frozen')
    if (change.revision !== before.revision) throw new CatalogueError(409, 'rule_version_changed')
    const changed = CONTENT_KEYS.filter((k) => change[k] !== undefined && !same(change[k], before[k]))
    if (changed.length === 0) return view(before, rights)
    const next: RuleVersionContent = { ...before }
    for (const k of changed) (next as Record<string, unknown>)[k] = change[k]
    check(next, await today(t))
    await t`
      update regulatory_rule_versions set
        permitted_categories = ${next.permittedCategories}::premises_category[], prescription_required = ${next.prescriptionRequired},
        controlled = ${next.controlled}, source_reference = ${next.sourceReference}, source_authority = ${next.sourceAuthority},
        source_checked_on = ${next.sourceCheckedOn}, effective_from = ${next.effectiveFrom}, effective_to = ${next.effectiveTo}
      where id = ${id}`
    const after = await loadVersion(t, productId, id)
    await audit(t, c, after, 'catalogue.rule_version_updated', { before })
    return view(after, rights)
  })
}

const MOVE_ACTIONS: Record<string, string> = {
  'Draft>Pending review': 'catalogue.rule_version_submitted',
  'Pending review>Draft': 'catalogue.rule_version_returned_to_draft',
  'Pending review>Approved': 'catalogue.rule_version_approved',
  'Approved>Suspended': 'catalogue.rule_version_suspended',
}
/** Moves that must say why. */
const NEEDS_REASON: ReadonlySet<RuleVersionStatus> = new Set(['Draft', 'Suspended'])
const ANYONE: CatalogueActor = { edit: true, approver: true, owner: true }

/**
 * Moves a version through Draft → Pending review → Approved → Suspended (or back to Draft). The caller names
 * the revision they looked at: an approval never covers content its maker did not see.
 */
export async function moveRuleVersion(
  deps: CatalogueDeps,
  c: Caller,
  productId: string,
  id: string,
  input: { to: RuleVersionStatus; revision: number; reason?: string | null | undefined },
): Promise<RuleVersionView> {
  return tenant(deps, c, async (t) => {
    const rights = await rightsOf(t, c)
    const before = await loadVersion(t, productId, id, true)
    if (!ruleVersionMoves(before.status, rights, { demo: before.demo }).includes(input.to)) {
      const exists = ruleVersionMoves(before.status, ANYONE, { demo: before.demo }).includes(input.to)
      throw exists ? new CatalogueError(403, 'not_permitted') : new CatalogueError(409, 'lifecycle_move_not_allowed')
    }
    if (input.revision !== before.revision) throw new CatalogueError(409, 'rule_version_changed')
    const reason = input.reason?.trim() || null
    if (NEEDS_REASON.has(input.to) && !reason) throw new CatalogueError(400, 'reason_required')
    // Submitted and approved content must be complete (source register, §3.4) and start today or later.
    if (input.to === 'Pending review' || input.to === 'Approved') check(before, await today(t), 'review')
    // An approval never silently cancels an approved version scheduled to start later (security review).
    if (input.to === 'Approved' && overriddenScheduledVersion((await versionsOf(t, productId)).map(asRule), before, await today(t))) {
      throw new CatalogueError(409, 'rule_overrides_scheduled')
    }
    await t`
      update regulatory_rule_versions set status = ${input.to},
        submitted_by = ${input.to === 'Pending review' ? c.userId : null},
        approved_by = ${input.to === 'Approved' ? c.userId : null},
        suspended_by = ${input.to === 'Suspended' ? c.userId : null}
      where id = ${id}`
    const after = await loadVersion(t, productId, id)
    await audit(t, c, after, MOVE_ACTIONS[`${before.status}>${input.to}`]!, { before: { status: before.status, revision: before.revision }, reason })
    return view(after, rights)
  })
}
