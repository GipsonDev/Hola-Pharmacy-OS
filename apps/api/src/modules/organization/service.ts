/**
 * Organization structure (spec §4, Phase 1 Step 1.4): legal entities, premises, warehouses and
 * stock locations. Every change and its audit record are written in ONE withTenant transaction.
 * Permissions are the pure rules in packages/rules; row-level security hides other organizations.
 * Selling and licence verification are not changed here (activation flow, Step 1.6).
 */
import { withTenant, type Sql, type TransactionSql } from '@hola/db'
import type { AppRole, LicenceStatus, PremisesCategory } from '@hola/domain'
import {
  canCreatePremises,
  canEditPremises,
  canManageLocationsAt,
  canManageOrganizationStructure,
  canSeeOrganizationStructure,
  canViewPremises,
  locationMustBeNonSellable,
  locationSellableByDefault,
} from '@hola/rules'
import type { Caller } from '../identity/caller.ts'
import { appendAudit } from '../audit/service.ts'

export class OrgError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** Extra fields for the error body (e.g. why a premises is not ready). */
    readonly detail?: Record<string, unknown>,
  ) {
    super(code)
  }
}

export type LegalEntity = { id: string; legalName: string; tin: string | null }
export type PremisesView = {
  id: string
  legalEntityId: string
  code: string
  name: string
  category: PremisesCategory
  status: 'Active' | 'Inactive'
  licenceStatus: LicenceStatus
  licenceNumber: string | null
  licenceExpiry: string | null
  picAssignment: string | null
  /** The named PIC (Step 1.6); the gate uses this. */
  picUserId: string | null
  licenceEvidenceDocumentId: string | null
  licenceVerifiedBy: string | null
  licenceVerifiedAt: string | null
  sellingEnabled: boolean
  sellingChangedBy: string | null
  sellingChangedAt: string | null
  region: string | null
}
export type Warehouse = { id: string; legalEntityId: string; name: string; authorizationStatus: LicenceStatus }
export type StockLocation = { id: string; premisesId: string | null; warehouseId: string | null; name: string; kind: string; sellable: boolean }

const day = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10))
const bool = (v: unknown) => v === true || v === 't' || v === 'true'
const legalEntity = (r: Record<string, unknown>): LegalEntity => ({ id: r.id as string, legalName: r.legal_name as string, tin: (r.tin as string | null) ?? null })
export const premises = (r: Record<string, unknown>): PremisesView => ({
  id: r.id as string,
  legalEntityId: r.legal_entity_id as string,
  code: r.code as string,
  name: r.name as string,
  category: r.category as PremisesCategory,
  status: r.status as 'Active' | 'Inactive',
  licenceStatus: r.licence_status as LicenceStatus,
  licenceNumber: (r.licence_number as string | null) ?? null,
  licenceExpiry: day(r.licence_expiry),
  picAssignment: (r.pic_assignment as string | null) ?? null,
  picUserId: (r.pic_user_id as string | null) ?? null,
  licenceEvidenceDocumentId: (r.licence_evidence_document_id as string | null) ?? null,
  licenceVerifiedBy: (r.licence_verified_by as string | null) ?? null,
  licenceVerifiedAt: (r.licence_verified_at as string | null) ?? null,
  sellingEnabled: bool(r.selling_enabled),
  sellingChangedBy: (r.selling_changed_by as string | null) ?? null,
  sellingChangedAt: (r.selling_changed_at as string | null) ?? null,
  region: (r.region as string | null) ?? null,
})
const warehouse = (r: Record<string, unknown>): Warehouse => ({
  id: r.id as string,
  legalEntityId: r.legal_entity_id as string,
  name: r.name as string,
  authorizationStatus: r.authorization_status as LicenceStatus,
})
const location = (r: Record<string, unknown>): StockLocation => ({
  id: r.id as string,
  premisesId: (r.premises_id as string | null) ?? null,
  warehouseId: (r.warehouse_id as string | null) ?? null,
  name: r.name as string,
  kind: r.kind as string,
  sellable: bool(r.sellable),
})

export const PREMISES_COLS = `id, legal_entity_id, code, name, category::text as category, status, licence_status::text as licence_status,
  licence_number, licence_expiry::text as licence_expiry, pic_assignment, pic_user_id, licence_evidence_document_id, licence_verified_by,
  to_char(licence_verified_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as licence_verified_at, selling_enabled, selling_changed_by,
  to_char(selling_changed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as selling_changed_at, region`
const WAREHOUSE_COLS = 'id, legal_entity_id, name, authorization_status::text as authorization_status'

/** The role the caller acts in for an audited change (most senior first). */
export function actingRole(c: Caller): AppRole | null {
  for (const r of ['Owner', 'General Manager'] as const) if (c.roles.includes(r)) return r
  return c.roles[0] ?? null
}

const isUniqueViolation = (e: unknown) => (e as { code?: unknown })?.code === '23505'

function tx<T>(sql: Sql, c: Caller, work: (tx: TransactionSql) => Promise<T>): Promise<T> {
  return withTenant(sql, c.organizationId, work)
}

// ---------------------------------------------------------------- legal entities
export async function listLegalEntities(sql: Sql, c: Caller): Promise<LegalEntity[]> {
  if (!canSeeOrganizationStructure(c.access)) throw new OrgError(403, 'not_permitted')
  return tx(sql, c, async (t) => (await t`select id, legal_name, tin from legal_entities order by legal_name`).map(legalEntity))
}

export async function createLegalEntity(sql: Sql, c: Caller, input: { legalName: string; tin?: string | null | undefined }): Promise<LegalEntity> {
  if (!canManageOrganizationStructure(c.access)) throw new OrgError(403, 'not_permitted')
  return tx(sql, c, async (t) => {
    const [r] = await t`insert into legal_entities (organization_id, legal_name, tin) values (${c.organizationId}, ${input.legalName}, ${input.tin ?? null})
      returning id, legal_name, tin`
    const created = legalEntity(r!)
    await appendAudit(t, c.organizationId, { actorUserId: c.userId, actorRole: actingRole(c), action: 'legal_entity.created', entityType: 'legal_entity', entityId: created.id, after: created })
    return created
  })
}

export async function updateLegalEntity(sql: Sql, c: Caller, id: string, input: { legalName?: string | undefined; tin?: string | null | undefined }): Promise<LegalEntity> {
  if (!canManageOrganizationStructure(c.access)) throw new OrgError(403, 'not_permitted')
  return tx(sql, c, async (t) => {
    const [before] = await t`select id, legal_name, tin from legal_entities where id = ${id} for update`
    if (!before) throw new OrgError(404, 'not_found')
    const [r] = await t`update legal_entities set legal_name = ${input.legalName ?? before.legal_name}, tin = ${input.tin === undefined ? before.tin : input.tin}
      where id = ${id} returning id, legal_name, tin`
    const after = legalEntity(r!)
    await appendAudit(t, c.organizationId, { actorUserId: c.userId, actorRole: actingRole(c), action: 'legal_entity.updated', entityType: 'legal_entity', entityId: id, before: legalEntity(before), after })
    return after
  })
}

// ---------------------------------------------------------------- premises
export async function listPremises(sql: Sql, c: Caller): Promise<PremisesView[]> {
  const rows = await tx(sql, c, (t) => t.unsafe(`select ${PREMISES_COLS} from premises order by name`))
  return rows.map((r) => premises(r)).filter((p) => canViewPremises(c.access, p.id)) // staff: assigned premises only (AC-02)
}

export async function getPremises(sql: Sql, c: Caller, id: string): Promise<PremisesView> {
  const [r] = await tx(sql, c, (t) => t.unsafe(`select ${PREMISES_COLS} from premises where id = $1`, [id]))
  if (!r) throw new OrgError(404, 'not_found') // other organizations are invisible (AC-01)
  if (!canViewPremises(c.access, id)) throw new OrgError(403, 'not_permitted') // not assigned (AC-02)
  return premises(r)
}

export type NewPremises = {
  legalEntityId: string
  code: string
  name: string
  category: PremisesCategory
  licenceNumber?: string | null | undefined
  licenceExpiry?: string | null | undefined
  picAssignment?: string | null | undefined
  region?: string | null | undefined
}

/** New premises start with selling disabled and licence evidence required (spec §4.3). */
export async function createPremises(sql: Sql, c: Caller, input: NewPremises): Promise<PremisesView> {
  if (!canCreatePremises(c.access)) throw new OrgError(403, 'not_permitted')
  try {
    return await tx(sql, c, async (t) => {
      const [le] = await t`select 1 from legal_entities where id = ${input.legalEntityId}`
      if (!le) throw new OrgError(404, 'legal_entity_not_found')
      const [r] = await t.unsafe(
        `insert into premises (organization_id, legal_entity_id, code, name, category, licence_number, licence_expiry, pic_assignment, region)
         values ($1, $2, $3, $4, $5::premises_category, $6, $7::date, $8, $9) returning ${PREMISES_COLS}`,
        [c.organizationId, input.legalEntityId, input.code, input.name, input.category, input.licenceNumber ?? null, input.licenceExpiry ?? null, input.picAssignment ?? null, input.region ?? null],
      )
      const created = premises(r!)
      await appendAudit(t, c.organizationId, { actorUserId: c.userId, actorRole: actingRole(c), premisesId: created.id, action: 'premises.created', entityType: 'premises', entityId: created.id, after: created })
      return created
    })
  } catch (e) {
    if (isUniqueViolation(e)) throw new OrgError(409, 'premises_code_taken')
    throw e
  }
}

export type PremisesChange = {
  name?: string | undefined
  status?: 'Active' | 'Inactive' | undefined
  licenceNumber?: string | null | undefined
  licenceExpiry?: string | null | undefined
  picAssignment?: string | null | undefined
  region?: string | null | undefined
}

export async function updatePremises(sql: Sql, c: Caller, id: string, input: PremisesChange): Promise<PremisesView> {
  return tx(sql, c, async (t) => {
    const [r0] = await t.unsafe(`select ${PREMISES_COLS} from premises where id = $1 for update`, [id])
    if (!r0) throw new OrgError(404, 'not_found')
    if (!canEditPremises(c.access, id)) throw new OrgError(403, 'not_permitted')
    if (input.status !== undefined && !c.roles.includes('Owner')) throw new OrgError(403, 'not_permitted') // opening/closing a branch: Owner
    const before = premises(r0)
    const pick = <K extends keyof PremisesChange>(k: K, current: unknown) => (input[k] === undefined ? current : input[k])
    const [r] = await t.unsafe(
      `update premises set name = $2, status = $3, licence_number = $4, licence_expiry = $5::date, pic_assignment = $6, region = $7
       where id = $1 returning ${PREMISES_COLS}`,
      [id, pick('name', before.name), pick('status', before.status), pick('licenceNumber', before.licenceNumber), pick('licenceExpiry', before.licenceExpiry), pick('picAssignment', before.picAssignment), pick('region', before.region)] as never[],
    )
    const after = premises(r!)
    await appendAudit(t, c.organizationId, { actorUserId: c.userId, actorRole: actingRole(c), premisesId: id, action: 'premises.updated', entityType: 'premises', entityId: id, before, after })
    return after
  })
}

// ---------------------------------------------------------------- warehouses
export async function listWarehouses(sql: Sql, c: Caller): Promise<Warehouse[]> {
  if (!canSeeOrganizationStructure(c.access)) throw new OrgError(403, 'not_permitted')
  return tx(sql, c, async (t) => (await t.unsafe(`select ${WAREHOUSE_COLS} from warehouses order by name`)).map((r) => warehouse(r)))
}

export async function createWarehouse(sql: Sql, c: Caller, input: { legalEntityId: string; name: string }): Promise<Warehouse> {
  if (!canManageOrganizationStructure(c.access)) throw new OrgError(403, 'not_permitted')
  return tx(sql, c, async (t) => {
    const [le] = await t`select 1 from legal_entities where id = ${input.legalEntityId}`
    if (!le) throw new OrgError(404, 'legal_entity_not_found')
    const [r] = await t.unsafe(`insert into warehouses (organization_id, legal_entity_id, name) values ($1, $2, $3) returning ${WAREHOUSE_COLS}`, [c.organizationId, input.legalEntityId, input.name])
    const created = warehouse(r!)
    await appendAudit(t, c.organizationId, { actorUserId: c.userId, actorRole: actingRole(c), action: 'warehouse.created', entityType: 'warehouse', entityId: created.id, after: created })
    return created
  })
}

export async function updateWarehouse(sql: Sql, c: Caller, id: string, input: { name: string }): Promise<Warehouse> {
  if (!canManageOrganizationStructure(c.access)) throw new OrgError(403, 'not_permitted')
  return tx(sql, c, async (t) => {
    const [r0] = await t.unsafe(`select ${WAREHOUSE_COLS} from warehouses where id = $1 for update`, [id])
    if (!r0) throw new OrgError(404, 'not_found')
    const [r] = await t.unsafe(`update warehouses set name = $2 where id = $1 returning ${WAREHOUSE_COLS}`, [id, input.name])
    const after = warehouse(r!)
    await appendAudit(t, c.organizationId, { actorUserId: c.userId, actorRole: actingRole(c), action: 'warehouse.updated', entityType: 'warehouse', entityId: id, before: warehouse(r0), after })
    return after
  })
}

// ---------------------------------------------------------------- stock locations
export async function listLocations(sql: Sql, c: Caller, where: { premisesId?: string; warehouseId?: string }): Promise<StockLocation[]> {
  if (where.premisesId !== undefined) await getPremises(sql, c, where.premisesId) // 404 / 403 as for the premises
  else if (!canSeeOrganizationStructure(c.access)) throw new OrgError(403, 'not_permitted')
  return tx(sql, c, async (t) => {
    const rows = where.premisesId !== undefined
      ? await t`select id, premises_id, warehouse_id, name, kind, sellable from stock_locations where premises_id = ${where.premisesId} order by name`
      : await t`select id, premises_id, warehouse_id, name, kind, sellable from stock_locations where warehouse_id = ${where.warehouseId!} order by name`
    return rows.map(location)
  })
}

export async function createLocation(
  sql: Sql,
  c: Caller,
  input: { premisesId?: string | undefined; warehouseId?: string | undefined; name: string; kind: string; sellable?: boolean | undefined },
): Promise<StockLocation> {
  const where = input.premisesId !== undefined ? { premisesId: input.premisesId } : { warehouseId: input.warehouseId! }
  const mustNotSell = locationMustBeNonSellable({ ...where, kind: input.kind })
  if (input.sellable === true && mustNotSell) throw new OrgError(400, 'location_must_be_non_sellable')
  return tx(sql, c, async (t) => {
    const [parent] = where.premisesId !== undefined ? await t`select 1 from premises where id = ${where.premisesId}` : await t`select 1 from warehouses where id = ${where.warehouseId!}`
    if (!parent) throw new OrgError(404, 'not_found')
    if (!canManageLocationsAt(c.access, where)) throw new OrgError(403, 'not_permitted')
    const [r] = await t`
      insert into stock_locations (organization_id, premises_id, warehouse_id, name, kind, sellable)
      values (${c.organizationId}, ${where.premisesId ?? null}, ${where.warehouseId ?? null}, ${input.name}, ${input.kind}, ${input.sellable ?? locationSellableByDefault({ ...where, kind: input.kind })})
      returning id, premises_id, warehouse_id, name, kind, sellable`
    const created = location(r!)
    await appendAudit(t, c.organizationId, { actorUserId: c.userId, actorRole: actingRole(c), premisesId: where.premisesId ?? null, action: 'stock_location.created', entityType: 'stock_location', entityId: created.id, after: created })
    return created
  })
}

export async function updateLocation(sql: Sql, c: Caller, id: string, input: { name?: string | undefined; sellable?: boolean | undefined }): Promise<StockLocation> {
  return tx(sql, c, async (t) => {
    const [r0] = await t`select id, premises_id, warehouse_id, name, kind, sellable from stock_locations where id = ${id} for update`
    if (!r0) throw new OrgError(404, 'not_found')
    const before = location(r0)
    const where = before.premisesId !== null ? { premisesId: before.premisesId } : { warehouseId: before.warehouseId! }
    if (!canManageLocationsAt(c.access, where)) throw new OrgError(403, 'not_permitted')
    if (input.sellable === true && locationMustBeNonSellable({ ...where, kind: before.kind })) throw new OrgError(400, 'location_must_be_non_sellable')
    const [r] = await t`update stock_locations set name = ${input.name ?? before.name}, sellable = ${input.sellable ?? before.sellable}
      where id = ${id} returning id, premises_id, warehouse_id, name, kind, sellable`
    const after = location(r!)
    await appendAudit(t, c.organizationId, { actorUserId: c.userId, actorRole: actingRole(c), premisesId: before.premisesId, action: 'stock_location.updated', entityType: 'stock_location', entityId: id, before, after })
    return after
  })
}
