/**
 * Premises assortment, prices and tax codes (V2.1 §3, §7; spec §6.2; Phase 2 Step 2.3; decided 8 Dec 2026).
 * Who may change what is packages/rules (canManageAssortment, canManagePrices, canSetTaxCode); what a price or
 * a set of stock levels must be is priceProblems / assortmentProblems; which price applies on a day is
 * resolvePrice. Migration 0021 holds the shape even if a check is skipped here. Every change and its audit
 * record are written in one transaction.
 */
import type { TransactionSql } from '@hola/db'
import type { PremisesCategory, ProductCategory, ProductLifecycle, TaxCode } from '@hola/domain'
import {
  assortmentProblems,
  canAuthorizeRangeMedicine,
  canCancelPrice,
  canManageAssortment,
  canManagePrices,
  canSetTaxCode,
  canViewPremises,
  priceProblems,
  rangeAuthorizationTarget,
  rangeWarning,
  resolvePrice,
  type AssortmentLevels,
  type RangeWarning,
  type PriceEntry,
} from '@hola/rules'
import type { Caller } from '../identity/caller.ts'
import { actorOf, appendAudit } from '../audit/service.ts'
import { credentialFactsOf, validPharmacistCredentialId } from '../credentials/service.ts'
import { getPremises, OrgError } from '../organization/service.ts'
import { ruleVersionsOf } from './rule-versions.ts'
import { audit as auditProduct, CatalogueError, detail, loadProduct, rightsOf, tenant, type CatalogueDeps, type ProductDetail } from './service.ts'

const ISO = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'

async function today(t: TransactionSql): Promise<string> {
  const [d] = await t`select app_business_day()::text as d`
  return d!.d as string
}

/** The premises, if the caller may see it (organization service: 404 elsewhere, 403 when not assigned). */
async function premisesFor(deps: CatalogueDeps, c: Caller, premisesId: string): Promise<{ id: string; code: string; name: string; category: PremisesCategory }> {
  try {
    const p = await getPremises(deps.sql, c, premisesId)
    return { id: p.id, code: p.code, name: p.name, category: p.category }
  } catch (e) {
    if (e instanceof OrgError) throw new CatalogueError(e.status, e.status === 404 ? 'premises_not_found' : 'not_permitted')
    throw e
  }
}

// ---------------------------------------------------------------- tax codes

/**
 * Sets a product's tax code and whether it is confirmed (the Owner only, ADR 0008). The caller names the
 * product revision they looked at. Each change says again whether the code is confirmed.
 */
export async function setTaxCode(
  deps: CatalogueDeps,
  c: Caller,
  productId: string,
  input: { taxCode: TaxCode; confirmed: boolean; revision: number },
): Promise<ProductDetail> {
  return tenant(deps, c, async (t) => {
    const rights = await rightsOf(t, c)
    const before = await loadProduct(t, productId, true)
    if (!canSetTaxCode(c.access)) throw new CatalogueError(403, 'not_permitted')
    if (before.lifecycle === 'Withdrawn') throw new CatalogueError(409, 'product_withdrawn')
    if (input.revision !== before.revision) throw new CatalogueError(409, 'product_changed')
    const confirmedBy = input.confirmed ? c.userId : null
    const unchanged = input.taxCode === before.taxCode && (before.taxCodeConfirmedBy !== null) === input.confirmed
    if (unchanged) return detail(before, rights)
    // A changed code is provisional until confirmed again (migration 0021): change it first, then confirm.
    if (input.taxCode !== before.taxCode) await t`update master_products set tax_code = ${input.taxCode}, tax_code_confirmed_by = null where id = ${productId}`
    await t`update master_products set tax_code_confirmed_by = ${confirmedBy} where id = ${productId}`
    const after = await loadProduct(t, productId)
    await auditProduct(t, c, after, 'catalogue.tax_code_set', { before: { taxCode: before.taxCode, taxCodeConfirmedBy: before.taxCodeConfirmedBy } })
    return detail(after, rights)
  })
}

// ---------------------------------------------------------------- assortment

export type AssortmentRow = AssortmentLevels & {
  id: string
  premisesId: string
  productId: string
  active: boolean
  revision: number
  createdBy: string
  createdAt: string
  updatedBy: string | null
  updatedAt: string
  /**
   * The current authorization of a prescription or controlled medicine here by the pharmacist in charge (V2.1 §17,
   * AC-31): who, when, on which of their credentials, under which rule version. Every past one is in
   * premises_assortment_authorizations.
   */
  authorizedBy: string | null
  authorizedAt: string | null
  authorizationCredentialId: string | null
  authorizedRuleVersionId: string | null
  authorizedRuleVersion: number | null
  /** Its rule version in force, or an approved later one, needs that authorization (rangeAuthorizationTarget). */
  needsAuthorization: boolean
  /** The rule version an authorization must name now, with what it requires; null when none is needed. */
  authorizationTarget: { id: string; version: number; prescriptionRequired: boolean; controlled: boolean } | null
  /** In the range and needing an authorization under `authorizationTarget` that it does not have. */
  awaitingAuthorization: boolean
  product: {
    productNumber: number
    genericName: string
    brandName: string | null
    strength: string | null
    dosageForm: string | null
    category: ProductCategory
    lifecycle: ProductLifecycle
    demo: boolean
    baseUnit: string
    taxCode: TaxCode
    taxCodeConfirmed: boolean
  }
  /** Packs in use, largest first. */
  packs: Array<{ id: string; code: string; label: string; factor: number }>
  /**
   * Why the product still cannot be sold here under today's rule version, or null (a warning only: the sale
   * check refuses it anyway; compliance review of Step 2.3).
   */
  warning: RangeWarning | null
}

export type PriceEntryView = PriceEntry & {
  productId: string
  reason: string | null
  createdBy: string
  cancelledBy: string | null
  cancelledAt: string | null
}

export type AssortmentList = {
  premises: { id: string; code: string; name: string; category: PremisesCategory }
  rows: AssortmentRow[]
  /** Organization and this premises' price entries for the packs listed (resolve with packages/rules resolvePrice). */
  prices: PriceEntryView[]
  /** Today's business day (Africa/Dar_es_Salaam). */
  today: string
  allowed: { manage: boolean; prices: boolean; organizationPrices: boolean; authorize: boolean }
}

const ASSORTMENT_COLUMNS = (t: TransactionSql) => t`
  a.id, a.premises_id, a.product_id, a.active, a.min_qty, a.reorder_point, a.max_qty, a.revision, a.created_by, a.authorized_by,
  to_char(a.authorized_at at time zone 'UTC', ${ISO}) as authorized_at, a.authorization_credential_id, a.authorized_rule_version_id,
  (select rv.version from regulatory_rule_versions rv where rv.id = a.authorized_rule_version_id) as authorized_rule_version,
  to_char(a.created_at at time zone 'UTC', ${ISO}) as created_at, a.updated_by, to_char(a.updated_at at time zone 'UTC', ${ISO}) as updated_at,
  p.product_number, p.generic_name, p.brand_name, p.strength, p.dosage_form, p.category, p.lifecycle, p.demo, p.base_unit, p.tax_code,
  p.tax_code_confirmed_by is not null as tax_code_confirmed,
  coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'code', k.code, 'label', k.label, 'factor', k.factor) order by k.factor desc)
    from product_packs k where k.product_id = p.id and k.retired_on is null), '[]') as packs`

const assortmentRow = (r: Record<string, unknown>): AssortmentRow => ({
  id: r.id as string,
  premisesId: r.premises_id as string,
  productId: r.product_id as string,
  active: r.active as boolean,
  minQty: (r.min_qty as number | null) ?? null,
  reorderPoint: (r.reorder_point as number | null) ?? null,
  maxQty: (r.max_qty as number | null) ?? null,
  revision: r.revision as number,
  createdBy: r.created_by as string,
  createdAt: r.created_at as string,
  updatedBy: (r.updated_by as string | null) ?? null,
  updatedAt: r.updated_at as string,
  authorizedBy: (r.authorized_by as string | null) ?? null,
  authorizedAt: (r.authorized_at as string | null) ?? null,
  authorizationCredentialId: (r.authorization_credential_id as string | null) ?? null,
  authorizedRuleVersionId: (r.authorized_rule_version_id as string | null) ?? null,
  authorizedRuleVersion: r.authorized_rule_version === null || r.authorized_rule_version === undefined ? null : Number(r.authorized_rule_version),
  needsAuthorization: false,
  authorizationTarget: null,
  awaitingAuthorization: false,
  product: {
    productNumber: Number(r.product_number),
    genericName: r.generic_name as string,
    brandName: (r.brand_name as string | null) ?? null,
    strength: (r.strength as string | null) ?? null,
    dosageForm: (r.dosage_form as string | null) ?? null,
    category: r.category as ProductCategory,
    lifecycle: r.lifecycle as ProductLifecycle,
    demo: r.demo as boolean,
    baseUnit: r.base_unit as string,
    taxCode: r.tax_code as TaxCode,
    taxCodeConfirmed: r.tax_code_confirmed as boolean,
  },
  packs: r.packs as AssortmentRow['packs'],
  warning: null,
})

/**
 * Adds each row's range warning for a premises of `category`, and its authorization state: which rule version an
 * authorization must name now, and whether the row is waiting for one (rangeAuthorizationTarget, AC-31).
 */
async function warned(t: TransactionSql, rows: AssortmentRow[], category: PremisesCategory): Promise<AssortmentRow[]> {
  const versions = await ruleVersionsOf(t, [...new Set(rows.map((r) => r.productId))])
  const at = new Date()
  return rows.map((r) => {
    const target = rangeAuthorizationTarget(versions, r.productId, at)
    return {
      ...r,
      warning: rangeWarning(versions, r.productId, category, at),
      needsAuthorization: target !== null,
      authorizationTarget: target ? { id: target.id!, version: target.version, prescriptionRequired: target.prescriptionRequired, controlled: target.controlled === true } : null,
      awaitingAuthorization: r.active && target !== null && r.authorizedRuleVersionId !== target.id,
    }
  })
}

/**
 * The caller's own valid Pharmacist credential recorded at this premises when they may authorize, or withdraw an
 * authorization of, a prescription or controlled medicine in its range (canAuthorizeRangeMedicine: the
 * Superintendent / PIC role and that credential, both at this premises; V2.1 §17, AC-31), otherwise null.
 * Migration 0022 checks the same again.
 */
async function authorizingCredential(t: TransactionSql, c: Caller, premisesId: string): Promise<string | null> {
  const day = await today(t)
  if (!canAuthorizeRangeMedicine(c.access, await credentialFactsOf(t, c.userId), premisesId, day)) return null
  return validPharmacistCredentialId(t, c.userId, day, premisesId)
}

/**
 * The wording the pharmacist confirms when authorizing (web: range.authorizeNote), recorded with each
 * authorization in the audit chain. Change the version when the wording changes.
 */
export const RANGE_ATTESTATION = 'range-authorization/2026-12-13'

/**
 * A refusal by migration 0022's trigger after the checks here passed (a credential suspended or a role ended in
 * between): the caller's answer, not a server error (security review of PR C).
 */
function refusedByDatabase(e: unknown): never {
  const code = (e as { code?: string }).code
  if (code === '42501') throw new CatalogueError(403, 'not_permitted')
  if (code === '23514' && /already authorized/.test(String((e as { message?: string }).message))) throw new CatalogueError(409, 'range_already_authorized')
  throw e
}

const PRICE_COLUMNS = (t: TransactionSql) => t`
  id, premises_id, product_id, pack_id, price_tzs, follows_organization, effective_from::text as effective_from, status, reason, created_by,
  to_char(created_at at time zone 'UTC', ${ISO}) as created_at, cancelled_by, to_char(cancelled_at at time zone 'UTC', ${ISO}) as cancelled_at`

const priceView = (r: Record<string, unknown>): PriceEntryView => ({
  id: r.id as string,
  premisesId: (r.premises_id as string | null) ?? null,
  productId: r.product_id as string,
  packId: r.pack_id as string,
  // bigint arrives as a string: whole TZS, always a safe integer (≤ 1 000 000 000 in the column check).
  priceTzs: r.price_tzs === null ? null : Number(r.price_tzs),
  followsOrganization: r.follows_organization as boolean,
  effectiveFrom: r.effective_from as string,
  status: r.status as PriceEntry['status'],
  reason: (r.reason as string | null) ?? null,
  createdBy: r.created_by as string,
  createdAt: r.created_at as string,
  cancelledBy: (r.cancelled_by as string | null) ?? null,
  cancelledAt: (r.cancelled_at as string | null) ?? null,
})

async function loadRow(t: TransactionSql, premisesId: string, productId: string, lock = false): Promise<AssortmentRow | null> {
  const [r] = lock
    ? await t`select ${ASSORTMENT_COLUMNS(t)} from premises_assortments a join master_products p on p.id = a.product_id
        where a.premises_id = ${premisesId} and a.product_id = ${productId} for update of a`
    : await t`select ${ASSORTMENT_COLUMNS(t)} from premises_assortments a join master_products p on p.id = a.product_id
        where a.premises_id = ${premisesId} and a.product_id = ${productId}`
  return r ? assortmentRow(r) : null
}

/** A row's own state, as recorded in the audit chain (before and after use the same shape: security review of PR C). */
function stateOf(r: AssortmentRow) {
  const { product: _p, packs: _k, warning: _w, needsAuthorization: _n, authorizationTarget: _t, awaitingAuthorization: _a, ...state } = r
  return state
}

function auditRow(t: TransactionSql, c: Caller, r: AssortmentRow, action: string, before?: AssortmentRow, reason?: string, extra?: Record<string, unknown>) {
  return appendAudit(t, c.organizationId, {
    ...actorOf(c),
    premisesId: r.premisesId,
    action,
    entityType: 'premises_assortment',
    entityId: r.id,
    ...(before ? { before: stateOf(before) } : {}),
    after: { ...stateOf(r), ...extra },
    ...(reason ? { reason } : {}),
  })
}

function checkLevels(l: AssortmentLevels) {
  const problem = assortmentProblems(l)[0]
  if (problem) throw new CatalogueError(400, problem)
}

/** The products a premises stocks (active and not), with this premises' and the organization's price entries. */
export async function listAssortment(deps: CatalogueDeps, c: Caller, premisesId: string): Promise<AssortmentList> {
  const premises = await premisesFor(deps, c, premisesId)
  return tenant(deps, c, async (t) => {
    const rows = await warned(
      t,
      (await t`select ${ASSORTMENT_COLUMNS(t)} from premises_assortments a join master_products p on p.id = a.product_id
        where a.premises_id = ${premisesId} order by a.active desc, lower(p.generic_name), p.strength nulls first, p.product_number`).map(assortmentRow),
      premises.category,
    )
    const productIds = rows.map((r) => r.productId)
    const prices = productIds.length
      ? (await t`select ${PRICE_COLUMNS(t)} from price_entries where product_id = any(${productIds}::uuid[])
          and (premises_id is null or premises_id = ${premisesId}) order by effective_from, created_at`).map(priceView)
      : []
    return {
      premises,
      rows,
      prices,
      today: await today(t),
      allowed: {
        manage: canManageAssortment(c.access, premisesId),
        prices: canManagePrices(c.access, premisesId),
        organizationPrices: canManagePrices(c.access, null),
        authorize: (await authorizingCredential(t, c, premisesId)) !== null,
      },
    }
  })
}

/** Adds a product to a premises' assortment (the Owner, or that premises' General Manager). */
export async function addToAssortment(
  deps: CatalogueDeps,
  c: Caller,
  premisesId: string,
  input: { productId: string } & AssortmentLevels,
): Promise<AssortmentRow> {
  const premises = await premisesFor(deps, c, premisesId)
  if (!canManageAssortment(c.access, premisesId)) throw new CatalogueError(403, 'not_permitted')
  checkLevels(input)
  return tenant(deps, c, async (t) => {
    const product = await loadProduct(t, input.productId)
    if (product.lifecycle === 'Withdrawn') throw new CatalogueError(409, 'product_withdrawn')
    if (await loadRow(t, premisesId, input.productId)) throw new CatalogueError(409, 'assortment_exists')
    // Adding never authorizes: a prescription or controlled medicine waits for the pharmacist in charge to
    // authorize it as its own step, with the attestation (V2.1 §17, compliance review of PR C).
    try {
      await t`insert into premises_assortments (organization_id, premises_id, product_id, min_qty, reorder_point, max_qty, created_by)
        values (${c.organizationId}, ${premisesId}, ${input.productId}, ${input.minQty}, ${input.reorderPoint}, ${input.maxQty}, ${c.userId})`
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new CatalogueError(409, 'assortment_exists')
      throw e
    }
    const [row] = await warned(t, [(await loadRow(t, premisesId, input.productId))!], premises.category)
    await auditRow(t, c, row!, 'catalogue.assortment_added')
    return row!
  })
}

export type AssortmentChange = { active?: boolean | undefined; minQty?: number | null | undefined; reorderPoint?: number | null | undefined; maxQty?: number | null | undefined; revision: number }

/** Changes a premises' assortment row: stock levels, or stops / starts stocking the product. Names the revision seen. */
export async function updateAssortment(deps: CatalogueDeps, c: Caller, premisesId: string, productId: string, change: AssortmentChange): Promise<AssortmentRow> {
  const premises = await premisesFor(deps, c, premisesId)
  if (!canManageAssortment(c.access, premisesId)) throw new CatalogueError(403, 'not_permitted')
  return tenant(deps, c, async (t) => {
    const before = await loadRow(t, premisesId, productId, true)
    if (!before) throw new CatalogueError(404, 'assortment_not_found')
    if (change.revision !== before.revision) throw new CatalogueError(409, 'assortment_changed')
    const next = {
      active: change.active ?? before.active,
      minQty: change.minQty === undefined ? before.minQty : change.minQty,
      reorderPoint: change.reorderPoint === undefined ? before.reorderPoint : change.reorderPoint,
      maxQty: change.maxQty === undefined ? before.maxQty : change.maxQty,
    }
    if (next.active === before.active && next.minQty === before.minQty && next.reorderPoint === before.reorderPoint && next.maxQty === before.maxQty) {
      return (await warned(t, [before], premises.category))[0]!
    }
    checkLevels(next)
    if (next.active && !before.active && before.product.lifecycle === 'Withdrawn') throw new CatalogueError(409, 'product_withdrawn')
    // Taking a product out clears its authorization (migration 0022); putting it back never authorizes it.
    await t`update premises_assortments set active = ${next.active}, min_qty = ${next.minQty}, reorder_point = ${next.reorderPoint},
      max_qty = ${next.maxQty}, updated_by = ${c.userId} where id = ${before.id}`
    const [after] = await warned(t, [(await loadRow(t, premisesId, productId))!], premises.category)
    await auditRow(t, c, after!, 'catalogue.assortment_updated', before)
    return after!
  })
}

/**
 * Whether the caller's request is a retry of the change that took the row from `revision` to the one it has now:
 * one change since, and it was this action by this caller (the last audit entry for the row). Then the row is
 * returned instead of a conflict (security review of PR C), and nothing is posted twice.
 */
async function isRetry(t: TransactionSql, c: Caller, before: AssortmentRow, revision: number, action: string): Promise<boolean> {
  if (before.revision !== revision + 1) return false
  const [last] = await t`select action, actor_user_id from audit_events
    where entity_type = 'premises_assortment' and entity_id = ${before.id} order by chain_position desc limit 1`
  return last?.action === action && last.actor_user_id === c.userId
}

/**
 * Loads the row for a pharmacist's decision (authorize, withdraw, decline): the caller must be the pharmacist in
 * charge here with a valid credential recorded here, and the row locked. Returns the credential and the row.
 */
async function forPharmacist(t: TransactionSql, c: Caller, premisesId: string, productId: string, category: PremisesCategory) {
  const credential = await authorizingCredential(t, c, premisesId)
  if (!credential) throw new CatalogueError(403, 'not_permitted')
  const row = await loadRow(t, premisesId, productId, true)
  if (!row) throw new CatalogueError(404, 'assortment_not_found')
  return { credential, before: (await warned(t, [row], category))[0]! }
}

/**
 * The pharmacist in charge authorizes a prescription or controlled medicine in this premises' range, under the
 * rule version it needs now (rangeAuthorizationTarget), having confirmed the attestation (V2.1 §17, AC-31). Names
 * the revision seen. A retry of the same authorization returns it instead of a conflict (security review of PR C).
 */
export async function authorizeInRange(deps: CatalogueDeps, c: Caller, premisesId: string, productId: string, input: { revision: number; attested: true }): Promise<AssortmentRow> {
  const premises = await premisesFor(deps, c, premisesId)
  return tenant(deps, c, async (t) => {
    const { credential, before } = await forPharmacist(t, c, premisesId, productId, premises.category)
    const target = before.authorizationTarget
    if (await isRetry(t, c, before, input.revision, 'catalogue.assortment_authorized')) return before
    if (input.revision !== before.revision) throw new CatalogueError(409, 'assortment_changed')
    if (!before.active) throw new CatalogueError(409, 'range_not_active')
    if (!target) throw new CatalogueError(409, 'range_authorization_not_needed')
    if (!before.awaitingAuthorization) throw new CatalogueError(409, 'range_already_authorized')
    try {
      await t`update premises_assortments set authorized_by = ${c.userId}, authorization_credential_id = ${credential},
        authorized_rule_version_id = ${target.id}, updated_by = ${c.userId} where id = ${before.id}`
    } catch (e) {
      refusedByDatabase(e)
    }
    const [after] = await warned(t, [(await loadRow(t, premisesId, productId))!], premises.category)
    await auditRow(t, c, after!, 'catalogue.assortment_authorized', before, undefined, { attested: input.attested, attestation: RANGE_ATTESTATION })
    return after!
  })
}

/**
 * The pharmacist in charge withdraws an authorization, with a reason: the product stays in the range but is not
 * sold until authorized again (provisional, 13 Dec 2026). A retry returns the withdrawn row.
 */
export async function withdrawInRange(
  deps: CatalogueDeps,
  c: Caller,
  premisesId: string,
  productId: string,
  input: { revision: number; reason: string },
): Promise<AssortmentRow> {
  const premises = await premisesFor(deps, c, premisesId)
  return tenant(deps, c, async (t) => {
    const { before } = await forPharmacist(t, c, premisesId, productId, premises.category)
    if (await isRetry(t, c, before, input.revision, 'catalogue.assortment_authorization_withdrawn')) return before
    if (input.revision !== before.revision) throw new CatalogueError(409, 'assortment_changed')
    if (!before.active) throw new CatalogueError(409, 'range_not_active')
    // An authorization under an earlier rule version no longer covers the sale: nothing to withdraw (as the screen shows).
    if (before.authorizedBy === null || before.awaitingAuthorization) throw new CatalogueError(409, 'range_not_authorized')
    try {
      await t`update premises_assortments set authorized_by = null, authorization_credential_id = null, authorized_rule_version_id = null,
        updated_by = ${c.userId} where id = ${before.id}`
    } catch (e) {
      refusedByDatabase(e)
    }
    const [after] = await warned(t, [(await loadRow(t, premisesId, productId))!], premises.category)
    await auditRow(t, c, after!, 'catalogue.assortment_authorization_withdrawn', before, input.reason)
    return after!
  })
}

/**
 * The pharmacist in charge declines one awaiting authorization: it leaves the range, with the reason recorded.
 * A retry returns the declined row.
 */
export async function declineInRange(
  deps: CatalogueDeps,
  c: Caller,
  premisesId: string,
  productId: string,
  input: { revision: number; reason: string },
): Promise<AssortmentRow> {
  const premises = await premisesFor(deps, c, premisesId)
  return tenant(deps, c, async (t) => {
    const { before } = await forPharmacist(t, c, premisesId, productId, premises.category)
    if (await isRetry(t, c, before, input.revision, 'catalogue.assortment_declined')) return before
    if (input.revision !== before.revision) throw new CatalogueError(409, 'assortment_changed')
    if (!before.active) throw new CatalogueError(409, 'range_not_active')
    if (!before.needsAuthorization) throw new CatalogueError(409, 'range_authorization_not_needed')
    if (!before.awaitingAuthorization) throw new CatalogueError(409, 'range_already_authorized')
    await t`update premises_assortments set active = false, updated_by = ${c.userId} where id = ${before.id}`
    const [after] = await warned(t, [(await loadRow(t, premisesId, productId))!], premises.category)
    await auditRow(t, c, after!, 'catalogue.assortment_declined', before, input.reason)
    return after!
  })
}

/**
 * Whether `premisesId` stocks the product (an active assortment row), and the rule version number under which
 * the pharmacist in charge authorized it there, or null. Used by the eligibility check (productEligibility).
 */
export async function stocks(t: TransactionSql, premisesId: string, productId: string): Promise<{ inAssortment: boolean; rangeAuthorizedVersion: number | null }> {
  const [r] = await t`select a.active, rv.version as authorized_version from premises_assortments a
    left join regulatory_rule_versions rv on rv.id = a.authorized_rule_version_id
    where a.premises_id = ${premisesId} and a.product_id = ${productId}`
  const active = r?.active === true
  return { inAssortment: active, rangeAuthorizedVersion: active && r!.authorized_version !== null ? Number(r!.authorized_version) : null }
}

/** stocks() for several products in one query (sync replay, Step 2.4 PR B security review M3). Absent products are not stocked. */
export async function stocksOf(
  t: TransactionSql,
  premisesId: string,
  productIds: ReadonlyArray<string>,
): Promise<Map<string, { inAssortment: boolean; rangeAuthorizedVersion: number | null }>> {
  const rows = productIds.length
    ? await t`select a.product_id, a.active, rv.version as authorized_version from premises_assortments a
        left join regulatory_rule_versions rv on rv.id = a.authorized_rule_version_id
        where a.premises_id = ${premisesId} and a.product_id = any(${productIds as string[]}::uuid[])`
    : []
  const found = new Map(rows.map((r) => [r.product_id as string, r]))
  return new Map(
    productIds.map((id) => {
      const r = found.get(id)
      const active = r?.active === true
      return [id, { inAssortment: active, rangeAuthorizedVersion: active && r!.authorized_version !== null ? Number(r!.authorized_version) : null }]
    }),
  )
}

// ---------------------------------------------------------------- prices

export type PriceList = {
  /** Organization entries and those of premises the caller may see, oldest first. */
  entries: PriceEntryView[]
  today: string
  allowed: { organization: boolean }
}

/** A product's price entries (organization and the premises the caller may see). Every signed-in staff member reads. */
export async function listPrices(deps: CatalogueDeps, c: Caller, productId: string): Promise<PriceList> {
  return tenant(deps, c, async (t) => {
    await loadProduct(t, productId)
    const rows = (await t`select ${PRICE_COLUMNS(t)} from price_entries where product_id = ${productId} order by effective_from, created_at`).map(priceView)
    return {
      entries: rows.filter((e) => e.premisesId === null || canViewPremises(c.access, e.premisesId)),
      today: await today(t),
      allowed: { organization: canManagePrices(c.access, null) },
    }
  })
}

export type NewPrice = {
  packId: string
  /** null: the organization price */
  premisesId: string | null
  /** null only with followsOrganization */
  priceTzs: number | null
  followsOrganization: boolean
  effectiveFrom: string
  reason?: string | null | undefined
}

function auditPrice(t: TransactionSql, c: Caller, e: PriceEntryView, action: string, before?: unknown) {
  return appendAudit(t, c.organizationId, {
    ...actorOf(c),
    premisesId: e.premisesId,
    action,
    entityType: 'price_entry',
    entityId: e.id,
    reason: e.reason,
    before,
    after: e,
  })
}

/**
 * Adds a price entry for one pack: the organization price (Owner) or a premises price (Owner or that
 * premises' General Manager), starting today or later. Entries are never changed: a new one supersedes.
 */
export async function addPrice(deps: CatalogueDeps, c: Caller, productId: string, input: NewPrice): Promise<PriceEntryView> {
  if (input.premisesId !== null) await premisesFor(deps, c, input.premisesId)
  if (!canManagePrices(c.access, input.premisesId)) throw new CatalogueError(403, 'not_permitted')
  if (input.followsOrganization) {
    if (input.premisesId === null || input.priceTzs !== null) throw new CatalogueError(400, 'price_follows_needs_premises')
  } else if (input.priceTzs === null) {
    throw new CatalogueError(400, 'price_not_positive')
  }
  return tenant(deps, c, async (t) => {
    const product = await loadProduct(t, productId)
    if (product.lifecycle === 'Withdrawn') throw new CatalogueError(409, 'product_withdrawn')
    const pack = product.packs.find((k) => k.id === input.packId)
    if (!pack) throw new CatalogueError(404, 'pack_not_found')
    if (pack.retiredOn !== null) throw new CatalogueError(409, 'pack_retired')
    const day = await today(t)
    const problem = input.followsOrganization
      ? input.effectiveFrom < day
        ? 'price_effective_from_past'
        : undefined
      : priceProblems({ priceTzs: input.priceTzs!, effectiveFrom: input.effectiveFrom }, day)[0]
    if (problem) throw new CatalogueError(400, problem)
    const [r] = await t`insert into price_entries (organization_id, premises_id, pack_id, price_tzs, follows_organization, effective_from, reason, created_by)
      values (${c.organizationId}, ${input.premisesId}, ${input.packId}, ${input.priceTzs}, ${input.followsOrganization}, ${input.effectiveFrom},
        ${input.reason?.trim() || null}, ${c.userId})
      returning ${PRICE_COLUMNS(t)}`
    const entry = priceView(r!)
    await auditPrice(t, c, entry, 'catalogue.price_set')
    return entry
  })
}

/** Cancels a price entry that has not started yet (who may set it may cancel it). */
export async function cancelPrice(deps: CatalogueDeps, c: Caller, productId: string, entryId: string): Promise<PriceEntryView> {
  return tenant(deps, c, async (t) => {
    const [r] = await t`select ${PRICE_COLUMNS(t)} from price_entries where id = ${entryId} and product_id = ${productId} for update`
    if (!r) throw new CatalogueError(404, 'price_entry_not_found')
    const before = priceView(r)
    if (before.premisesId !== null && !canViewPremises(c.access, before.premisesId)) throw new CatalogueError(404, 'price_entry_not_found')
    if (!canManagePrices(c.access, before.premisesId)) throw new CatalogueError(403, 'not_permitted')
    if (!canCancelPrice(before, await today(t))) throw new CatalogueError(409, 'price_started')
    const [a] = await t`update price_entries set status = 'Cancelled', cancelled_by = ${c.userId} where id = ${entryId} returning ${PRICE_COLUMNS(t)}`
    const after = priceView(a!)
    await auditPrice(t, c, after, 'catalogue.price_cancelled', { status: before.status })
    return after
  })
}

/** The price of each pack in use at a premises today (null: not priced, so not sold). Used by the eligibility check. */
export async function packPricesNow(
  t: TransactionSql,
  premisesId: string,
  productId: string,
): Promise<
  Array<{ packId: string; code: string; label: string; factor: number; priceTzs: number | null; source: 'premises' | 'organization' | null; priceEntryId: string | null; priced: boolean }>
> {
  const day = await today(t)
  const packs = await t`select id, code, label, factor from product_packs where product_id = ${productId} and retired_on is null order by factor desc`
  const entries = (await t`select ${PRICE_COLUMNS(t)} from price_entries where product_id = ${productId}
    and (premises_id is null or premises_id = ${premisesId})`).map(priceView)
  return packs.map((k) => {
    const p = resolvePrice(entries, { packId: k.id as string, premisesId, day })
    return {
      packId: k.id as string,
      code: k.code as string,
      label: k.label as string,
      factor: k.factor as number,
      priceTzs: p?.priceTzs ?? null,
      source: p?.source ?? null,
      priceEntryId: p?.entryId ?? null,
      // A pack without a price is never sold, whatever the eligibility status (security review of Step 2.3).
      priced: p !== null,
    }
  })
}
