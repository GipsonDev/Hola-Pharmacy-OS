import { UUID_PATTERN, type BatchStatus } from '@hola/domain'
import { batchMoveAllowed, batchNumberProblem, canChangeBatchStatus, canCreateBatch, canReadBatch, canViewPremises, isCalendarDay, type BatchHolding, type SaleLineFacts } from '@hola/rules'
import { withTenant, type TransactionSql } from '@hola/db'
import type { Caller } from '../identity/caller.ts'
import { actorOf, appendAudit } from '../audit/service.ts'
import { CatalogueError, loadProduct } from '../catalogue/service.ts'
import { credentialFactsOf } from '../credentials/service.ts'
import { locationsHiddenFrom } from './counts.ts'
import { InventoryError, type InventoryDeps } from './posting.ts'

/**
 * Batches (spec §7.2, §7.5; Phase 2 Step 2.5 PR A, decided 14 Dec 2026, provisional until the superintendent
 * pharmacist signs off). A batch is a product's manufacturer batch number and expiry, organization-wide; its
 * status is organization-wide too. Who may block or unblock it: packages/rules canChangeBatchStatus; migration
 * 0025 enforces the moves, the history and unblocking by the pharmacist in charge everywhere it is held.
 */

/**
 * What inventory knows now about the batches of a replayed offline sale (Phase 2 Step 2.4 PR B): product, status
 * and expiry. For sync replay (saleLineIssues). Runs in the caller's tenant transaction (withTenant): batches this
 * organization does not have are absent (row-level security).
 */
export async function batchFacts(t: TransactionSql, batchIds: ReadonlyArray<string>): Promise<Map<string, NonNullable<SaleLineFacts['batch']>>> {
  const wanted = [...new Set(batchIds)].filter((id) => UUID_PATTERN.test(id))
  if (wanted.length === 0) return new Map()
  const rows = await t`select id, product_id, status, expiry::text as expiry from stock_batches where id = any(${wanted}::uuid[])`
  return new Map(rows.map((b) => [b.id as string, { productId: b.product_id as string, status: b.status as BatchStatus, expiry: b.expiry as string }]))
}

export type BatchView = {
  id: string
  productId: string
  batchNumber: string
  /** YYYY-MM-DD */
  expiry: string
  status: BatchStatus
  statusReason: string | null
  statusChangedAt: string | null
  createdAt: string
}

export type BatchHistoryEntry = {
  fromStatus: BatchStatus | null
  toStatus: BatchStatus
  changedBy: string | null
  reason: string | null
  /** A recall or regulator notice number, when given (AC-15). */
  reference: string | null
  /** An unblock: the actor's valid Pharmacist credentials at the premises holding the batch then. */
  credentialIds: string[] | null
  changedAt: string
}

/** Where the batch is held now, by premises (or warehouse) and location (AC-15: located). */
export type BatchHoldingRow = { premisesId: string | null; warehouseId: string | null; locationId: string; locationName: string; onHand: number }
/** A holding as the caller sees it: at a location they are counting, listed with no quantity (blind count). */
export type BatchHoldingView = Omit<BatchHoldingRow, 'onHand'> & { onHand: number | null; hiddenForCount: boolean }

const ISO = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
const BATCH_COLUMNS = (t: TransactionSql) => t`id, product_id, batch_number, expiry::text as expiry, status, status_reason,
  to_char(status_changed_at at time zone 'UTC', ${ISO}) as status_changed_at, to_char(created_at at time zone 'UTC', ${ISO}) as created_at`
const batchView = (r: Record<string, unknown>): BatchView => ({
  id: r.id as string,
  productId: r.product_id as string,
  batchNumber: r.batch_number as string,
  expiry: r.expiry as string,
  status: r.status as BatchStatus,
  statusReason: (r.status_reason as string | null) ?? null,
  statusChangedAt: (r.status_changed_at as string | null) ?? null,
  createdAt: r.created_at as string,
})

async function loadBatch(t: TransactionSql, id: string, lock = false): Promise<BatchView> {
  if (!UUID_PATTERN.test(id)) throw new InventoryError(404, 'batch_not_found')
  const [r] = lock ? await t`select ${BATCH_COLUMNS(t)} from stock_batches where id = ${id} for update` : await t`select ${BATCH_COLUMNS(t)} from stock_batches where id = ${id}`
  if (!r) throw new InventoryError(404, 'batch_not_found')
  return batchView(r)
}

async function holdingsOf(t: TransactionSql, batchId: string): Promise<BatchHoldingRow[]> {
  return (
    await t`select l.premises_id, l.warehouse_id, l.id, l.name, b.on_hand from stock_balances b join stock_locations l on l.id = b.location_id
      where b.batch_id = ${batchId} and b.on_hand > 0 order by l.premises_id nulls last, l.name`
  ).map((r) => ({
    premisesId: (r.premises_id as string | null) ?? null,
    warehouseId: (r.warehouse_id as string | null) ?? null,
    locationId: r.id as string,
    locationName: r.name as string,
    onHand: Number(r.on_hand),
  }))
}

/** Where a batch is held now: the premises with stock of it, and whether a warehouse holds some. */
const holdingOf = (rows: ReadonlyArray<BatchHoldingRow>): BatchHolding => ({
  premises: [...new Set(rows.flatMap((r) => (r.premisesId ? [r.premisesId] : [])))].sort(),
  warehouse: rows.some((r) => r.warehouseId !== null),
})

const today = async (t: TransactionSql) => ((await t`select app_business_day()::text as day`) as unknown as [{ day: string }])[0].day

/**
 * Creates a batch of a product, or returns it if this product already has a batch with that number and expiry.
 * The same number with another expiry is refused: a batch's identity never changes.
 */
export async function createBatch(
  deps: InventoryDeps,
  c: Caller,
  input: { productId: string; batchNumber: string; expiry: string },
): Promise<{ batch: BatchView; created: boolean }> {
  if (!canCreateBatch(c.access)) throw new InventoryError(403, 'not_permitted')
  const problem = batchNumberProblem(input.batchNumber)
  if (problem) throw new InventoryError(400, problem)
  if (!isCalendarDay(input.expiry)) throw new InventoryError(400, 'expiry_invalid')
  return withTenant(deps.sql, c.organizationId, async (t) => {
    try {
      const product = await loadProduct(t, input.productId)
      if (product.lifecycle === 'Withdrawn') throw new InventoryError(409, 'product_withdrawn')
    } catch (e) {
      if (e instanceof CatalogueError) throw new InventoryError(404, 'product_not_found')
      throw e
    }
    const existing = async () => {
      const [r] = await t`select ${BATCH_COLUMNS(t)} from stock_batches where product_id = ${input.productId} and batch_number = ${input.batchNumber}`
      if (!r) return null
      const b = batchView(r)
      if (b.expiry !== input.expiry) throw new InventoryError(409, 'batch_expiry_mismatch')
      return b
    }
    const found = await existing()
    if (found) return { batch: found, created: false }
    let r
    try {
      ;[r] = await t`insert into stock_batches (organization_id, product_id, batch_number, expiry, created_by)
        values (${c.organizationId}, ${input.productId}, ${input.batchNumber}, ${input.expiry}::date, ${c.userId}) returning id`
    } catch (e) {
      // The same batch created at the same moment by someone else: answered as theirs (or refused if it differs).
      if ((e as { code?: string }).code === '23505') {
        const raced = await existing()
        if (raced) return { batch: raced, created: false }
      }
      throw e
    }
    const batch = await loadBatch(t, r!.id as string)
    await appendAudit(t, c.organizationId, { ...actorOf(c), action: 'inventory.batch_created', entityType: 'stock_batch', entityId: batch.id, after: batch })
    return { batch, created: true }
  })
}

/**
 * Moves a batch from `from` (the status the user saw) to `to`, with a reason and, for a recall or regulator notice,
 * its reference. Blocking or recalling the whole batch: the Owner or the pharmacist at a premises holding it;
 * unblocking: the pharmacist in charge at every premises holding it, never while a warehouse holds some
 * (canChangeBatchStatus; the database checks the moves and the unblocking too). A repeat with the same idempotency
 * key returns the batch as it is and changes nothing (non-negotiable 9).
 */
export async function changeBatchStatus(
  deps: InventoryDeps,
  c: Caller,
  batchId: string,
  input: { idempotencyKey: string; from: BatchStatus; to: BatchStatus; reason: string; reference?: string | null | undefined },
): Promise<BatchView> {
  if (typeof input.idempotencyKey !== 'string' || input.idempotencyKey.length < 1 || input.idempotencyKey.length > 200) throw new InventoryError(400, 'invalid_body')
  const reason = input.reason.trim()
  if (reason.length < 3 || reason.length > 200) throw new InventoryError(400, 'reason_required')
  const reference = input.reference?.trim() || null
  if (reference !== null && reference.length > 100) throw new InventoryError(400, 'invalid_body')
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const seen = await loadBatch(t, batchId)
    if (!batchMoveAllowed(input.from, input.to)) throw new InventoryError(409, 'batch_move_not_allowed')
    const holdings = await holdingsOf(t, seen.id)
    const holding = holdingOf(holdings)
    if (!canChangeBatchStatus(c.access, await credentialFactsOf(t, c.userId), input.from, input.to, holding, await today(t))) {
      throw new InventoryError(403, 'not_permitted')
    }
    let r
    try {
      ;[r] = await t`select replayed, from_status, previous_reason, previous_reference
        from change_batch_status(${input.idempotencyKey}, ${seen.id}, ${input.from}, ${input.to}, ${c.userId}, ${reason}, ${reference})`
    } catch (e) {
      const code = (e as { code?: string }).code
      if (code === 'HLB01') throw new InventoryError(409, 'batch_changed')
      // HLK01, or the same key used on another batch at the same moment (the history's unique key).
      if (code === 'HLK01' || code === '23505') throw new InventoryError(409, 'idempotency_key_reused')
      if (code === 'HLA01' || code === 'HLT01') throw new InventoryError(403, 'not_permitted')
      if (code === '23514') throw new InventoryError(409, 'batch_move_not_allowed')
      throw e
    }
    const after = await loadBatch(t, seen.id)
    if (r!.replayed !== true) {
      // The state it changed from, as read under the database's lock (security re-check N3).
      const before = { ...seen, status: r!.from_status as BatchStatus, statusReason: (r!.previous_reason as string | null) ?? null }
      await appendAudit(t, c.organizationId, {
        ...actorOf(c),
        premisesId: holding.premises[0] ?? null,
        action: 'inventory.batch_status_changed',
        entityType: 'stock_batch',
        entityId: after.id,
        before: { ...before, reference: (r!.previous_reference as string | null) ?? null },
        // Where it was held when it changed, with quantities (AC-15: located).
        after: { ...after, reference, holdings },
        reason,
      })
    }
    return after
  })
}

/**
 * A batch with where it is held now and every status it has had (AC-15: located). For whoever may create batches:
 * the history names people and reasons (security review L4).
 */
export async function batchDetail(deps: InventoryDeps, c: Caller, batchId: string): Promise<BatchView & { holdings: BatchHoldingView[]; history: BatchHistoryEntry[] }> {
  if (!canReadBatch(c.access)) throw new InventoryError(403, 'not_permitted')
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const batch = await loadBatch(t, batchId)
    const history = await t`select from_status, to_status, changed_by, reason, reference, credential_ids,
        to_char(changed_at at time zone 'UTC', ${ISO}) as changed_at
      from stock_batch_status_changes where batch_id = ${batch.id} order by changed_at, id`
    return {
      ...batch,
      // Stock at the premises the caller may see; the Owner sees every premises and warehouse (compliance N2).
      // ... and never the quantity at a location the caller is counting (blind count, Step 2.5 PR B): listed, locked,
      // as on the inventory screen (Step 2.5 PR C1).
      // A counted location is listed whenever the inventory read lists it (any balance or reservation, below zero
      // too), so the two reads together never tell a counter its sign (security check of PR C1, L1).
      holdings: await (async () => {
        const counting = await locationsHiddenFrom(t, c.access)
        const rows = await t`select l.premises_id, l.warehouse_id, l.id, l.name, b.on_hand from stock_balances b join stock_locations l on l.id = b.location_id
          where b.batch_id = ${batch.id} and (b.on_hand <> 0 or b.reserved <> 0) order by l.premises_id nulls last, l.name`
        return rows
          .map((r) => ({
            premisesId: (r.premises_id as string | null) ?? null,
            warehouseId: (r.warehouse_id as string | null) ?? null,
            locationId: r.id as string,
            locationName: r.name as string,
            onHand: Number(r.on_hand),
          }))
          .filter((h) => (h.premisesId ? canViewPremises(c.access, h.premisesId) : c.roles.includes('Owner')))
          .filter((h) => counting.has(h.locationId) || h.onHand > 0)
          .map((h): BatchHoldingView => (counting.has(h.locationId) ? { ...h, onHand: null, hiddenForCount: true } : { ...h, hiddenForCount: false }))
      })(),
      history: history.map((h) => ({
        fromStatus: (h.from_status as BatchStatus | null) ?? null,
        toStatus: h.to_status as BatchStatus,
        changedBy: (h.changed_by as string | null) ?? null,
        reason: (h.reason as string | null) ?? null,
        reference: (h.reference as string | null) ?? null,
        credentialIds: (h.credential_ids as string[] | null) ?? null,
        changedAt: h.changed_at as string,
      })),
    }
  })
}

