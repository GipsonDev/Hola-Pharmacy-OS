/**
 * The master catalogue: products and their pack hierarchy (spec §6, Phase 2 Step 2.1, AC-09; decided
 * 7 Dec 2026). Permissions and pack rules are the pure functions in packages/rules (catalogueRights,
 * lifecycleMoves, packProblems, gtinProblem); migration 0019 holds the shape even if a check is skipped
 * here. Every change and its audit record are written in one withTenant transaction, with the product
 * row locked.
 */
import { withTenant, type Sql, type TransactionSql } from '@hola/db'
import type { Pack, ProductCategory, ProductLifecycle, TaxCode } from '@hola/domain'
import {
  catalogueRights,
  CLINICAL_FIELDS,
  clinicalDetailsEditable,
  detailsEditable,
  gtinProblem,
  lifecycleMoves,
  packProblems,
  type CatalogueActor,
} from '@hola/rules'
import type { Caller } from '../identity/caller.ts'
import { actorOf, appendAudit, PROFESSIONAL_SENIORITY } from '../audit/service.ts'
import { credentialFactsOf } from '../credentials/service.ts'

export class CatalogueError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}

export type CatalogueDeps = { sql: Sql }

export type PackView = {
  id: string
  code: string
  label: string
  factor: number
  gtin: string | null
  internalCode: string
  retiredOn: string | null
  createdAt: string
}

export type ProductView = {
  id: string
  productNumber: number
  genericName: string
  brandName: string | null
  strength: string | null
  dosageForm: string | null
  route: string | null
  manufacturer: string | null
  registrationReference: string | null
  category: ProductCategory
  storage: string | null
  baseUnit: string
  lifecycle: ProductLifecycle
  /** Seed data: fictional, for demonstration only (CLAUDE.md working rules). */
  demo: boolean
  /** Moves on with every change; reviews and approvals name the revision they looked at. */
  revision: number
  createdBy: string | null
  createdAt: string
  updatedAt: string
  reviewedBy: string | null
  reviewedAt: string | null
  approvedBy: string | null
  approvedAt: string | null
  suspendedBy: string | null
  suspendedAt: string | null
  suspendedAs: 'Owner' | 'Pharmacist' | null
  /** TRA tax code (ADR 0008): provisional until the Owner confirms it (Step 2.3). */
  taxCode: TaxCode
  taxCodeConfirmedBy: string | null
  taxCodeConfirmedAt: string | null
  packs: PackView[]
}

/** A product with what the caller may do with it (the API decides; screens only show it). */
export type ProductDetail = ProductView & {
  allowed: { edit: boolean; editClinical: boolean; addPack: boolean; moves: ProductLifecycle[]; setTaxCode: boolean }
}

const ISO = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
const PRODUCT_COLUMNS = (t: TransactionSql) => t`
  id, product_number, generic_name, brand_name, strength, dosage_form, route, manufacturer, registration_reference, category, storage,
  base_unit, lifecycle, demo, revision, created_by, to_char(created_at at time zone 'UTC', ${ISO}) as created_at,
  to_char(updated_at at time zone 'UTC', ${ISO}) as updated_at, reviewed_by, to_char(reviewed_at at time zone 'UTC', ${ISO}) as reviewed_at,
  approved_by, to_char(approved_at at time zone 'UTC', ${ISO}) as approved_at, suspended_by,
  to_char(suspended_at at time zone 'UTC', ${ISO}) as suspended_at, suspended_as, tax_code, tax_code_confirmed_by,
  to_char(tax_code_confirmed_at at time zone 'UTC', ${ISO}) as tax_code_confirmed_at`
const PACK_COLUMNS = (t: TransactionSql) => t`
  id, product_id, code, label, factor, gtin, internal_code, retired_on::text as retired_on, to_char(created_at at time zone 'UTC', ${ISO}) as created_at`

const packView = (r: Record<string, unknown>): PackView => ({
  id: r.id as string,
  code: r.code as string,
  label: r.label as string,
  factor: r.factor as number,
  gtin: (r.gtin as string | null) ?? null,
  internalCode: r.internal_code as string,
  retiredOn: (r.retired_on as string | null) ?? null,
  createdAt: r.created_at as string,
})

const productView = (r: Record<string, unknown>, packs: PackView[]): ProductView => ({
  id: r.id as string,
  productNumber: Number(r.product_number),
  genericName: r.generic_name as string,
  brandName: (r.brand_name as string | null) ?? null,
  strength: (r.strength as string | null) ?? null,
  dosageForm: (r.dosage_form as string | null) ?? null,
  route: (r.route as string | null) ?? null,
  manufacturer: (r.manufacturer as string | null) ?? null,
  registrationReference: (r.registration_reference as string | null) ?? null,
  category: r.category as ProductCategory,
  storage: (r.storage as string | null) ?? null,
  baseUnit: r.base_unit as string,
  lifecycle: r.lifecycle as ProductLifecycle,
  demo: r.demo as boolean,
  revision: r.revision as number,
  createdBy: (r.created_by as string | null) ?? null,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
  reviewedBy: (r.reviewed_by as string | null) ?? null,
  reviewedAt: (r.reviewed_at as string | null) ?? null,
  approvedBy: (r.approved_by as string | null) ?? null,
  approvedAt: (r.approved_at as string | null) ?? null,
  suspendedBy: (r.suspended_by as string | null) ?? null,
  suspendedAt: (r.suspended_at as string | null) ?? null,
  suspendedAs: (r.suspended_as as 'Owner' | 'Pharmacist' | null) ?? null,
  taxCode: r.tax_code as TaxCode,
  taxCodeConfirmedBy: (r.tax_code_confirmed_by as string | null) ?? null,
  taxCodeConfirmedAt: (r.tax_code_confirmed_at as string | null) ?? null,
  packs,
})

export async function rightsOf(t: TransactionSql, c: Caller): Promise<CatalogueActor> {
  const [d] = await t`select app_business_day()::text as d`
  return catalogueRights(c.access, await credentialFactsOf(t, c.userId), d!.d as string)
}

export async function loadProduct(t: TransactionSql, id: string, lock = false): Promise<ProductView> {
  const [r] = lock
    ? await t`select ${PRODUCT_COLUMNS(t)} from master_products where id = ${id} for update`
    : await t`select ${PRODUCT_COLUMNS(t)} from master_products where id = ${id}`
  if (!r) throw new CatalogueError(404, 'product_not_found')
  const packs = await t`select ${PACK_COLUMNS(t)} from product_packs where product_id = ${id} order by factor desc, created_at`
  return productView(r, packs.map(packView))
}

const inUse = (p: ProductView): Pack[] => p.packs.filter((k) => k.retiredOn === null).map(({ code, label, factor }) => ({ code, label, factor }))

export function detail(p: ProductView, rights: CatalogueActor): ProductDetail {
  const live = p.lifecycle !== 'Withdrawn'
  const frozen = !clinicalDetailsEditable(p.lifecycle)
  return {
    ...p,
    allowed: {
      // After approval only a pharmacist edits (compliance review of Step 2.1).
      edit: detailsEditable(p.lifecycle, rights),
      editClinical: live && rights.edit && !frozen,
      // Only a pharmacist adds a pack to an approved product (decided 7 Dec 2026).
      addPack: live && rights.edit && (!frozen || rights.approver),
      moves: lifecycleMoves(p.lifecycle, rights, { suspendedByApprover: p.suspendedAs === 'Pharmacist', demo: p.demo }),
      // The Owner sets and confirms tax codes (canSetTaxCode, ADR 0008); `owner` is the same Owner-role test.
      setTaxCode: live && rights.owner,
    },
  }
}

/** Refuses a pack set that breaks the hierarchy (AC-09), with the first problem's code. */
function checkPacks(packs: ReadonlyArray<Pack & { gtin?: string | null | undefined }>) {
  const problem = packProblems(packs)[0]
  if (problem) throw new CatalogueError(400, problem.code)
  for (const p of packs) {
    if (p.gtin != null) {
      const g = gtinProblem(p.gtin)
      if (g) throw new CatalogueError(400, g)
    }
  }
}

/** Unique-index violations as stable error codes. */
async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (e) {
    const err = e as { code?: string; constraint_name?: string }
    if (err.code === '23505' && err.constraint_name === 'product_packs_gtin_in_use') throw new CatalogueError(409, 'gtin_taken')
    if (err.code === '23505' && err.constraint_name === 'product_packs_code_in_use') throw new CatalogueError(409, 'pack_code_taken')
    if (err.code === '23505' && err.constraint_name === 'product_packs_internal_code') throw new CatalogueError(409, 'pack_code_taken')
    throw e
  }
}

/**
 * The pack's internal code: P000123-BOX, or BOX-2, BOX-3… when the code was used before (a retired pack). The
 * product row is locked, so the first free one stays free; codes may contain hyphens, so check, never count.
 */
async function internalCodeFor(t: TransactionSql, product: { id: string; productNumber: number }, code: string): Promise<string> {
  const base = `P${String(product.productNumber).padStart(6, '0')}-${code}`
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`
    const [taken] = await t`select 1 from product_packs where internal_code = ${candidate}`
    if (!taken) return candidate
  }
  throw new CatalogueError(409, 'pack_code_taken')
}

const auditState = (p: ProductView) => ({ ...p, packs: p.packs.map((k) => ({ ...k })) })

export function audit(t: TransactionSql, c: Caller, p: ProductView, action: string, extra: { before?: unknown; reason?: string | null } = {}) {
  return appendAudit(t, c.organizationId, {
    ...actorOf(c, PROFESSIONAL_SENIORITY),
    action,
    entityType: 'master_product',
    entityId: p.id,
    reason: extra.reason ?? null,
    before: extra.before,
    after: auditState(p),
  })
}

export function tenant<T>(deps: CatalogueDeps, c: Caller, work: (t: TransactionSql) => Promise<T>): Promise<T> {
  return withTenant(deps.sql, c.organizationId, work)
}

// ---------------------------------------------------------------- reads
export type ProductSummary = Pick<
  ProductView,
  'id' | 'productNumber' | 'genericName' | 'brandName' | 'strength' | 'dosageForm' | 'category' | 'lifecycle' | 'demo' | 'baseUnit'
> & { packs: Array<Pick<PackView, 'code' | 'label' | 'factor' | 'gtin' | 'internalCode'>> }

/** Products of the organization, by name; searches names, GTINs and internal codes. Every signed-in staff member reads. */
export async function listProducts(deps: CatalogueDeps, c: Caller, filter: { q?: string | undefined; lifecycle?: ProductLifecycle | undefined }) {
  return tenant(deps, c, async (t) => {
    const q = filter.q?.trim() ? `%${filter.q.trim().replace(/[\\%_]/g, (m) => '\\' + m)}%` : null
    const rows = await t`
      select p.id, p.product_number, p.generic_name, p.brand_name, p.strength, p.dosage_form, p.category, p.lifecycle, p.demo, p.base_unit,
        coalesce(jsonb_agg(jsonb_build_object('code', k.code, 'label', k.label, 'factor', k.factor, 'gtin', k.gtin, 'internalCode', k.internal_code)
          order by k.factor desc) filter (where k.id is not null), '[]') as packs
      from master_products p
      left join product_packs k on k.product_id = p.id and k.retired_on is null
      where (${filter.lifecycle ?? null}::text is null or p.lifecycle = ${filter.lifecycle ?? null})
        and (${q}::text is null or p.generic_name ilike ${q} or p.brand_name ilike ${q}
             or exists (select 1 from product_packs s where s.product_id = p.id and (s.gtin = ${filter.q?.trim() ?? ''} or s.internal_code ilike ${q})))
      group by p.id
      order by lower(p.generic_name), p.strength nulls first, p.product_number
      limit 500`
    return rows.map(
      (r): ProductSummary => ({
        id: r.id as string,
        productNumber: Number(r.product_number),
        genericName: r.generic_name as string,
        brandName: (r.brand_name as string | null) ?? null,
        strength: (r.strength as string | null) ?? null,
        dosageForm: (r.dosage_form as string | null) ?? null,
        category: r.category as ProductCategory,
        lifecycle: r.lifecycle as ProductLifecycle,
        demo: r.demo as boolean,
        baseUnit: r.base_unit as string,
        packs: r.packs as ProductSummary['packs'],
      }),
    )
  })
}

export async function getProduct(deps: CatalogueDeps, c: Caller, id: string): Promise<ProductDetail> {
  return tenant(deps, c, async (t) => detail(await loadProduct(t, id), await rightsOf(t, c)))
}

/** What the caller may do in the catalogue (the screens show only what the API allows). */
export async function myCatalogueRights(deps: CatalogueDeps, c: Caller): Promise<CatalogueActor> {
  return tenant(deps, c, (t) => rightsOf(t, c))
}

// ---------------------------------------------------------------- writes
export type ProductDetails = {
  genericName: string
  brandName?: string | null | undefined
  strength?: string | null | undefined
  dosageForm?: string | null | undefined
  route?: string | null | undefined
  manufacturer?: string | null | undefined
  registrationReference?: string | null | undefined
  category: ProductCategory
  storage?: string | null | undefined
  baseUnit: string
}
export type NewPack = { code: string; label: string; factor: number; gtin?: string | null | undefined }
export type NewProduct = ProductDetails & { packs: NewPack[] }

/** Creates a Draft product with its packs (Owner or a pharmacist approver). */
export async function createProduct(deps: CatalogueDeps, c: Caller, input: NewProduct): Promise<ProductDetail> {
  checkPacks(input.packs)
  return tenant(deps, c, async (t) => {
    const rights = await rightsOf(t, c)
    if (!rights.edit) throw new CatalogueError(403, 'not_permitted')
    return guarded(async () => {
      const [r] = await t`
        insert into master_products (organization_id, generic_name, brand_name, strength, dosage_form, route, manufacturer, registration_reference,
          category, storage, base_unit, created_by)
        values (${c.organizationId}, ${input.genericName}, ${input.brandName ?? null}, ${input.strength ?? null}, ${input.dosageForm ?? null},
          ${input.route ?? null}, ${input.manufacturer ?? null}, ${input.registrationReference ?? null}, ${input.category}, ${input.storage ?? null},
          ${input.baseUnit}, ${c.userId})
        returning id, product_number`
      const product = { id: r!.id as string, productNumber: Number(r!.product_number) }
      for (const p of input.packs) {
        await t`insert into product_packs (organization_id, product_id, code, label, factor, gtin, internal_code)
          values (${c.organizationId}, ${product.id}, ${p.code}, ${p.label}, ${p.factor}, ${p.gtin ?? null}, ${await internalCodeFor(t, product, p.code)})`
      }
      const created = await loadProduct(t, product.id)
      await audit(t, c, created, 'catalogue.product_created')
      return detail(created, rights)
    })
  })
}

const DETAIL_KEYS = ['genericName', 'brandName', 'strength', 'dosageForm', 'route', 'manufacturer', 'registrationReference', 'category', 'storage', 'baseUnit'] as const

/** Edits a product's details. Clinical details only before approval; a Reviewed product goes back to Draft (0019). */
export type ProductChange = { [K in keyof ProductDetails]?: ProductDetails[K] | undefined }

export async function updateProduct(deps: CatalogueDeps, c: Caller, id: string, change: ProductChange): Promise<ProductDetail> {
  return tenant(deps, c, async (t) => {
    const rights = await rightsOf(t, c)
    const before = await loadProduct(t, id, true)
    if (!rights.edit) throw new CatalogueError(403, 'not_permitted')
    if (before.lifecycle === 'Withdrawn') throw new CatalogueError(409, 'product_withdrawn')
    const changed = DETAIL_KEYS.filter((k) => change[k] !== undefined && (change[k] ?? null) !== (before[k] ?? null))
    if (changed.some((k) => (CLINICAL_FIELDS as ReadonlyArray<string>).includes(k)) && !clinicalDetailsEditable(before.lifecycle))
      throw new CatalogueError(409, 'product_frozen')
    if (!detailsEditable(before.lifecycle, rights)) throw new CatalogueError(403, 'not_permitted')
    // Nothing to change: no new revision, no audit record (a no-op must not void a pending approval).
    if (changed.length === 0) return detail(before, rights)
    const v = <K extends keyof ProductDetails>(k: K) => (change[k] === undefined ? (before[k] as ProductDetails[K]) : change[k])
    await t`
      update master_products set
        generic_name = ${v('genericName')}, brand_name = ${v('brandName') ?? null}, strength = ${v('strength') ?? null},
        dosage_form = ${v('dosageForm') ?? null}, route = ${v('route') ?? null}, manufacturer = ${v('manufacturer') ?? null},
        registration_reference = ${v('registrationReference') ?? null}, category = ${v('category')}, storage = ${v('storage') ?? null},
        base_unit = ${v('baseUnit')}
      where id = ${id}`
    const after = await loadProduct(t, id)
    await audit(t, c, after, 'catalogue.product_updated', { before: auditState(before) })
    return detail(after, rights)
  })
}

/** Adds a pack. To an approved product, only a pharmacist (decided 7 Dec 2026); the hierarchy must stay whole. */
export async function addPack(deps: CatalogueDeps, c: Caller, id: string, pack: NewPack): Promise<ProductDetail> {
  return tenant(deps, c, async (t) => {
    const rights = await rightsOf(t, c)
    const before = await loadProduct(t, id, true)
    if (!detail(before, rights).allowed.addPack) {
      if (before.lifecycle === 'Withdrawn') throw new CatalogueError(409, 'product_withdrawn')
      throw new CatalogueError(403, 'not_permitted')
    }
    checkPacks([...inUse(before), { ...pack, gtin: pack.gtin ?? null }])
    return guarded(async () => {
      await t`insert into product_packs (organization_id, product_id, code, label, factor, gtin, internal_code)
        values (${c.organizationId}, ${id}, ${pack.code}, ${pack.label}, ${pack.factor}, ${pack.gtin ?? null}, ${await internalCodeFor(t, before, pack.code)})`
      const after = await loadProduct(t, id)
      await audit(t, c, after, 'catalogue.pack_added', { before: auditState(before) })
      return detail(after, rights)
    })
  })
}

export type PackChange = { label?: string | undefined; gtin?: string | null | undefined; factor?: number | undefined }

/** Edits a pack's label or GTIN (after approval, a pharmacist only), its factor only before approval. */
export async function updatePack(deps: CatalogueDeps, c: Caller, id: string, packId: string, change: PackChange): Promise<ProductDetail> {
  return tenant(deps, c, async (t) => {
    const rights = await rightsOf(t, c)
    const before = await loadProduct(t, id, true)
    const pack = before.packs.find((k) => k.id === packId)
    if (!pack) throw new CatalogueError(404, 'pack_not_found')
    if (!rights.edit) throw new CatalogueError(403, 'not_permitted')
    if (before.lifecycle === 'Withdrawn') throw new CatalogueError(409, 'product_withdrawn')
    if (pack.retiredOn !== null) throw new CatalogueError(409, 'pack_retired')
    if (change.factor !== undefined && change.factor !== pack.factor && !clinicalDetailsEditable(before.lifecycle)) throw new CatalogueError(409, 'product_frozen')
    // After approval a label or barcode decides what is received and sold: a pharmacist's change (compliance review).
    if (!detailsEditable(before.lifecycle, rights)) throw new CatalogueError(403, 'not_permitted')
    const next = { code: pack.code, label: change.label ?? pack.label, factor: change.factor ?? pack.factor, gtin: change.gtin === undefined ? pack.gtin : change.gtin }
    if (next.label === pack.label && next.factor === pack.factor && next.gtin === pack.gtin) return detail(before, rights)
    checkPacks([...inUse(before).filter((k) => k.code !== pack.code), next])
    return guarded(async () => {
      await t`update product_packs set label = ${next.label}, factor = ${next.factor}, gtin = ${next.gtin} where id = ${packId}`
      const after = await loadProduct(t, id)
      await audit(t, c, after, 'catalogue.pack_updated', { before: auditState(before) })
      return detail(after, rights)
    })
  })
}

/** Retires a pack (never deleted). The packs left must still form a whole hierarchy with one base unit. */
export async function retirePack(deps: CatalogueDeps, c: Caller, id: string, packId: string, reason: string): Promise<ProductDetail> {
  return tenant(deps, c, async (t) => {
    const rights = await rightsOf(t, c)
    const before = await loadProduct(t, id, true)
    const pack = before.packs.find((k) => k.id === packId)
    if (!pack) throw new CatalogueError(404, 'pack_not_found')
    if (!rights.edit) throw new CatalogueError(403, 'not_permitted')
    if (before.lifecycle === 'Withdrawn') throw new CatalogueError(409, 'product_withdrawn')
    if (pack.retiredOn !== null) throw new CatalogueError(409, 'pack_retired')
    if (!detailsEditable(before.lifecycle, rights)) throw new CatalogueError(403, 'not_permitted')
    checkPacks(inUse(before).filter((k) => k.code !== pack.code))
    await t`update product_packs set retired_on = app_business_day() where id = ${packId}`
    const after = await loadProduct(t, id)
    await audit(t, c, after, 'catalogue.pack_retired', { before: auditState(before), reason })
    return detail(after, rights)
  })
}

const MOVE_ACTIONS: Record<string, string> = {
  'Draft>Reviewed': 'catalogue.product_reviewed',
  'Reviewed>Draft': 'catalogue.product_returned_to_draft',
  'Reviewed>Approved': 'catalogue.product_approved',
  'Approved>Active': 'catalogue.product_activated',
  'Active>Suspended': 'catalogue.product_suspended',
  'Suspended>Active': 'catalogue.product_reactivated',
}
/** Moves that must say why. */
const NEEDS_REASON: ReadonlySet<ProductLifecycle> = new Set(['Draft', 'Suspended', 'Withdrawn'])
const ANYONE: CatalogueActor = { edit: true, approver: true, owner: true }

/**
 * Moves a product through its lifecycle (spec §6.5). The caller names the revision they looked at: a
 * product changed since is refused, so a review or approval never covers details its maker did not see.
 */
export async function moveProduct(
  deps: CatalogueDeps,
  c: Caller,
  id: string,
  input: { to: ProductLifecycle; revision: number; reason?: string | null | undefined },
): Promise<ProductDetail> {
  return tenant(deps, c, async (t) => {
    const rights = await rightsOf(t, c)
    const before = await loadProduct(t, id, true)
    const ctx = { suspendedByApprover: before.suspendedAs === 'Pharmacist', demo: before.demo }
    if (!lifecycleMoves(before.lifecycle, rights, ctx).includes(input.to)) {
      const exists = lifecycleMoves(before.lifecycle, ANYONE, ctx).includes(input.to) || lifecycleMoves(before.lifecycle, ANYONE, { ...ctx, suspendedByApprover: !ctx.suspendedByApprover }).includes(input.to)
      throw exists ? new CatalogueError(403, 'not_permitted') : new CatalogueError(409, 'lifecycle_move_not_allowed')
    }
    if (input.revision !== before.revision) throw new CatalogueError(409, 'product_changed')
    const reason = input.reason?.trim() || null
    if (NEEDS_REASON.has(input.to) && !reason) throw new CatalogueError(400, 'reason_required')
    if (input.to === 'Reviewed' || input.to === 'Approved') checkPacks(inUse(before)) // never approve a broken hierarchy
    await t`
      update master_products set lifecycle = ${input.to},
        reviewed_by = ${input.to === 'Reviewed' ? c.userId : null},
        approved_by = ${input.to === 'Approved' ? c.userId : null},
        suspended_by = ${input.to === 'Suspended' ? c.userId : null},
        suspended_as = ${input.to === 'Suspended' ? (rights.approver ? 'Pharmacist' : 'Owner') : null}
      where id = ${id}`
    const after = await loadProduct(t, id)
    const action = input.to === 'Withdrawn' ? 'catalogue.product_withdrawn' : MOVE_ACTIONS[`${before.lifecycle}>${input.to}`]!
    await audit(t, c, after, action, { before: { lifecycle: before.lifecycle, revision: before.revision }, reason })
    return detail(after, rights)
  })
}
