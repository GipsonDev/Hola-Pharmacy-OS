import { UUID_PATTERN } from '@hola/domain'
import { canApproveCount, canCountAt, canViewPremises, countedQuantityProblem } from '@hola/rules'
import type { StaffAccess } from '@hola/rules'
import { withTenant, type TransactionSql } from '@hola/db'
import type { Caller } from '../identity/caller.ts'
import { actorOf, appendAudit } from '../audit/service.ts'
import { productLabels } from '../catalogue/sale-facts.ts'
import { terminalSyncTimes } from '../sync/status.ts'
import { InventoryError, type InventoryDeps } from './posting.ts'

/**
 * Stock counts (spec §7.4; Phase 2 Step 2.5 PR B, decided 14 Dec 2026). A count sheet per location, one open at a
 * time. Blind, enforced here (reviews of PR B):
 * - the expected quantity, the balance at count and the variance are shown to someone who may approve the count
 *   and took no part in it, once it is submitted; to anyone who may view the premises once it is approved; to the
 *   same non-participant approvers when it is rejected; and to nobody for a cancelled count;
 * - while a count at a location is undecided, the inventory read and batch holdings hide that location's
 *   quantities from everyone who could count there, except approvers who took no part (locationsHiddenFrom);
 * - the audit records keep the counted lines only, never the expected quantities.
 * The database functions (migration 0026) enforce the states, who counts and decides, that only an approval posts
 * the count's variances, the reason and the pharmacist in charge where needed, and a recount after a late sync.
 */

export type CountStatus = 'Open' | 'Submitted' | 'Approved' | 'Rejected' | 'Cancelled'

export type CountLineView = {
  batchId: string
  batchNumber: string
  expiry: string
  product: { id: string; genericName: string; strength: string | null; baseUnit: string }
  countedQty: number | null
  countedBy: string | null
  countedAt: string | null
  /** Shown only when the count is not blind for the caller. */
  expectedQty?: number | null
  balanceAtCount?: number | null
  variance?: number | null
  movedSinceOpen?: boolean | null
  /** A movement made before this line was counted reached the server after it (an offline sale synced late): approval will ask for a recount. */
  syncedLate?: boolean
}

/**
 * A terminal at the count's premises and when it last synced. notSyncedSinceOpen: nothing received from it since
 * the sheet was opened, so a sale made offline during the count may still arrive (a warning to the approver, not a
 * block).
 */
export type CountTerminalView = {
  terminalId: string
  registerCode: string
  label: string
  lastSyncedAt: string | null
  notSyncedSinceOpen: boolean
}

export type CountView = {
  id: string
  premisesId: string
  locationId: string
  locationName: string
  status: CountStatus
  openedBy: string
  openedAt: string
  submittedBy: string | null
  submittedAt: string | null
  decidedBy: string | null
  decidedAt: string | null
  decisionReason: string | null
  postingId: string | null
  /** true: expected quantities and variances are withheld from the caller. */
  blind: boolean
  /** While the count is undecided, and in the approval's answer as they were when it was approved; else empty. */
  terminals: CountTerminalView[]
  lines: CountLineView[]
}

const ISO = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
const ts = (v: unknown) => (v as string | null) ?? null

/**
 * The locations whose quantities are hidden from the caller: every location with an undecided count, from everyone
 * who took part in it or could count there; once it is submitted, an approver at that premises who took no part sees
 * them (reviews of PR B).
 */
export async function locationsHiddenFrom(t: TransactionSql, access: StaffAccess): Promise<Set<string>> {
  const rows = await t`select c.location_id, c.premises_id, c.status, c.opened_by, c.submitted_by,
      coalesce((select array_agg(distinct e.counted_by) from stock_count_entries e where e.count_id = c.id), '{}') as counted_by
    from stock_counts c where c.status in ('Open', 'Submitted')`
  const hidden = new Set<string>()
  for (const r of rows) {
    const count = { openedBy: r.opened_by as string, submittedBy: (r.submitted_by as string | null) ?? null, countedBy: (r.counted_by as string[]) ?? [] }
    const tookPart = access.userId === count.openedBy || access.userId === count.submittedBy || count.countedBy.includes(access.userId)
    const reviewer = canApproveCount(access, r.premises_id as string, count)
    // While the sheet is Open anyone who could still count there is blind, approvers included (re-review M-D).
    const stillCounting = r.status === 'Open' || !reviewer
    if (tookPart || (canCountAt(access, r.premises_id as string) && stillCounting)) hidden.add(r.location_id as string)
  }
  return hidden
}

async function loadCount(t: TransactionSql, c: Caller, id: string): Promise<CountView> {
  if (!UUID_PATTERN.test(id)) throw new InventoryError(404, 'count_not_found')
  const [r] = await t`select k.id, k.premises_id, k.location_id, l.name as location_name, k.status, k.opened_by, k.submitted_by, k.decided_by,
      k.decision_reason, k.posting_id,
      to_char(k.opened_at at time zone 'UTC', ${ISO}) as opened_at, to_char(k.submitted_at at time zone 'UTC', ${ISO}) as submitted_at,
      to_char(k.decided_at at time zone 'UTC', ${ISO}) as decided_at
    from stock_counts k join stock_locations l on l.id = k.location_id where k.id = ${id}`
  if (!r) throw new InventoryError(404, 'count_not_found')
  if (!canViewPremises(c.access, r.premises_id as string)) throw new InventoryError(403, 'not_permitted')
  const lines = await t`select cl.batch_id, b.batch_number, b.expiry::text as expiry, b.product_id, cl.expected_qty, cl.counted_qty, cl.counted_by,
      to_char(cl.counted_at at time zone 'UTC', ${ISO}) as counted_at, cl.balance_at_count, cl.moved_since_open,
      exists (select 1 from inventory_movements m where m.location_id = ${r.location_id as string} and m.batch_id = cl.batch_id
              and m.occurred_at <= cl.counted_at and m.posted_at > cl.counted_at) as synced_late
    from stock_count_lines cl join stock_batches b on b.id = cl.batch_id where cl.count_id = ${id} order by b.expiry, b.batch_number`
  const status = r.status as CountStatus
  // Everyone who ever entered a figure took part (stock_count_entries), not only the last counter of each line.
  const countedBy = (await t`select distinct counted_by from stock_count_entries where count_id = ${id}`).map((e) => e.counted_by as string)
  const reviewer = canApproveCount(c.access, r.premises_id as string, { openedBy: r.opened_by as string, submittedBy: ts(r.submitted_by), countedBy })
  const blind = !(status === 'Approved' || ((status === 'Submitted' || status === 'Rejected') && reviewer))
  const labels = await productLabels(t, lines.map((l) => l.product_id as string))
  const openedAt = r.opened_at as string
  const terminals: CountTerminalView[] =
    status === 'Open' || status === 'Submitted'
      ? (await terminalSyncTimes(t, r.premises_id as string)).map((k) => ({
          ...k,
          notSyncedSinceOpen: k.lastSyncedAt === null || Date.parse(k.lastSyncedAt) < Date.parse(openedAt),
        }))
      : []
  return {
    id: r.id as string,
    premisesId: r.premises_id as string,
    locationId: r.location_id as string,
    locationName: r.location_name as string,
    status,
    openedBy: r.opened_by as string,
    openedAt: r.opened_at as string,
    submittedBy: ts(r.submitted_by),
    submittedAt: ts(r.submitted_at),
    decidedBy: ts(r.decided_by),
    decidedAt: ts(r.decided_at),
    decisionReason: ts(r.decision_reason),
    postingId: ts(r.posting_id),
    blind,
    terminals,
    lines: lines.map((l) => {
      const p = labels.get(l.product_id as string)
      const counted = l.counted_qty === null ? null : Number(l.counted_qty)
      const balance = l.balance_at_count === null ? null : Number(l.balance_at_count)
      const view: CountLineView = {
        batchId: l.batch_id as string,
        batchNumber: l.batch_number as string,
        expiry: l.expiry as string,
        product: { id: l.product_id as string, genericName: p?.genericName ?? '', strength: p?.strength ?? null, baseUnit: p?.baseUnit ?? '' },
        countedQty: counted,
        countedBy: ts(l.counted_by),
        countedAt: ts(l.counted_at),
      }
      if (!blind) {
        view.expectedQty = l.expected_qty === null ? null : Number(l.expected_qty)
        view.balanceAtCount = balance
        view.variance = counted !== null && balance !== null ? counted - balance : null
        view.movedSinceOpen = (l.moved_since_open as boolean | null) ?? null
        view.syncedLate = l.synced_late === true
      }
      return view
    }),
  }
}

/** The database's refusals for counts, by action. */
function refused(e: unknown, stateCode: string): never {
  switch ((e as { code?: string }).code) {
    case 'HLC01':
      throw new InventoryError(409, stateCode)
    case 'HLC02':
      throw new InventoryError(409, 'count_needs_recount')
    case 'HLP01':
    case 'HLT01':
    case 'HLA01':
      throw new InventoryError(403, 'not_permitted')
    case '22003':
      throw new InventoryError(400, 'quantity_invalid')
    case '40P01':
    case '40001':
      throw new InventoryError(503, 'posting_retry')
    case 'HLK01':
      throw new InventoryError(409, 'idempotency_key_reused')
    case 'HLN01':
      throw new InventoryError(409, 'insufficient_stock')
    default:
      throw e
  }
}

const audit = (t: TransactionSql, c: Caller, v: CountView, action: string, extra: Record<string, unknown> = {}, reason?: string) =>
  appendAudit(t, c.organizationId, {
    ...actorOf(c),
    premisesId: v.premisesId,
    action,
    entityType: 'stock_count',
    entityId: v.id,
    // The counted quantities only, never the expected ones (the variances posted are in the posting itself).
    after: {
      status: v.status,
      locationId: v.locationId,
      postingId: v.postingId,
      lines: v.lines.map((l) => ({ batchId: l.batchId, countedQty: l.countedQty, countedBy: l.countedBy, countedAt: l.countedAt })),
      ...extra,
    },
    ...(reason ? { reason } : {}),
  })

/** Opens a count sheet at a location (one open per location). A repeat of the same request returns it. */
export async function openCount(deps: InventoryDeps, c: Caller, input: { idempotencyKey: string; locationId: string }): Promise<{ count: CountView; replayed: boolean }> {
  if (!UUID_PATTERN.test(input.locationId)) throw new InventoryError(404, 'location_unknown')
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const [loc] = await t`select premises_id from stock_locations where id = ${input.locationId}`
    if (!loc) throw new InventoryError(404, 'location_unknown')
    if (!loc.premises_id) throw new InventoryError(400, 'location_not_allowed')
    if (!canCountAt(c.access, loc.premises_id as string)) throw new InventoryError(403, 'not_permitted')
    let r
    try {
      ;[r] = await t`select count_id, replayed from open_stock_count(${input.idempotencyKey}, ${input.locationId}, ${c.userId})`
    } catch (e) {
      if ((e as { code?: string; message?: string }).code === 'HLV01') {
        throw new InventoryError(400, /500/.test((e as { message?: string }).message ?? '') ? 'count_too_large' : 'location_not_allowed')
      }
      refused(e, 'count_already_open')
    }
    const count = await loadCount(t, c, r!.count_id as string)
    if (r!.replayed !== true) await audit(t, c, count, 'inventory.count_opened')
    return { count, replayed: r!.replayed === true }
  })
}

export async function getCount(deps: InventoryDeps, c: Caller, id: string): Promise<CountView> {
  return withTenant(deps.sql, c.organizationId, (t) => loadCount(t, c, id))
}

/** The counts at a premises, newest first (without lines). */
export async function listCounts(deps: InventoryDeps, c: Caller, premisesId: string): Promise<{ counts: Array<Omit<CountView, 'lines' | 'blind' | 'terminals'>> }> {
  if (!canViewPremises(c.access, premisesId)) throw new InventoryError(403, 'not_permitted')
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const rows = await t`select k.id, k.premises_id, k.location_id, l.name as location_name, k.status, k.opened_by, k.submitted_by, k.decided_by,
        k.decision_reason, k.posting_id, to_char(k.opened_at at time zone 'UTC', ${ISO}) as opened_at,
        to_char(k.submitted_at at time zone 'UTC', ${ISO}) as submitted_at, to_char(k.decided_at at time zone 'UTC', ${ISO}) as decided_at
      from stock_counts k join stock_locations l on l.id = k.location_id where k.premises_id = ${premisesId} order by k.opened_at desc limit 200`
    return {
      counts: rows.map((r) => ({
        id: r.id as string,
        premisesId: r.premises_id as string,
        locationId: r.location_id as string,
        locationName: r.location_name as string,
        status: r.status as CountStatus,
        openedBy: r.opened_by as string,
        openedAt: r.opened_at as string,
        submittedBy: ts(r.submitted_by),
        submittedAt: ts(r.submitted_at),
        decidedBy: ts(r.decided_by),
        decidedAt: ts(r.decided_at),
        decisionReason: ts(r.decision_reason),
        postingId: ts(r.posting_id),
      })),
    }
  })
}

/** Records (or records again) a counted quantity on an open sheet; a batch the sheet did not list is added. */
export async function recordCountLine(deps: InventoryDeps, c: Caller, id: string, input: { batchId: string; countedQty: number }): Promise<CountView> {
  const problem = countedQuantityProblem(input.countedQty)
  if (problem) throw new InventoryError(400, problem)
  if (!UUID_PATTERN.test(input.batchId)) throw new InventoryError(400, 'batch_unknown')
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const before = await loadCount(t, c, id)
    if (!canCountAt(c.access, before.premisesId)) throw new InventoryError(403, 'not_permitted')
    const [known] = await t`select 1 from stock_batches where id = ${input.batchId}`
    if (!known) throw new InventoryError(400, 'batch_unknown')
    try {
      await t`select record_count_line(${before.id}, ${input.batchId}, ${input.countedQty}, ${c.userId})`
    } catch (e) {
      if ((e as { code?: string }).code === 'HLV01') {
        throw new InventoryError(400, /500/.test((e as { message?: string }).message ?? '') ? 'count_too_large' : 'quantity_invalid')
      }
      refused(e, 'count_not_open')
    }
    return loadCount(t, c, before.id)
  })
}

export async function submitCount(deps: InventoryDeps, c: Caller, id: string): Promise<CountView> {
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const before = await loadCount(t, c, id)
    if (!canCountAt(c.access, before.premisesId)) throw new InventoryError(403, 'not_permitted')
    let r
    try {
      ;[r] = await t`select replayed from submit_stock_count(${before.id}, ${c.userId})`
    } catch (e) {
      if ((e as { code?: string }).code === 'HLV01') throw new InventoryError(409, 'count_incomplete')
      refused(e, 'count_not_open')
    }
    const after = await loadCount(t, c, before.id)
    if (r!.replayed !== true) await audit(t, c, after, 'inventory.count_submitted')
    return after
  })
}

/**
 * Approves a submitted count: a second person with an approver role there; posts the variances, with the reason
 * (required when there is a variance). A variance at a quarantine location or on a blocked batch needs the
 * pharmacist in charge; a line touched by a late-synced sale needs a recount (both checked by the database).
 */
export async function approveCount(deps: InventoryDeps, c: Caller, id: string, input: { reason?: string | null | undefined } = {}): Promise<CountView> {
  const reason = input.reason?.trim() || null
  if (reason !== null && (reason.length < 3 || reason.length > 200)) throw new InventoryError(400, 'reason_required')
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const before = await loadCount(t, c, id)
    let r
    try {
      ;[r] = await t`select posting_id, replayed from approve_stock_count(${before.id}, ${c.userId}, ${reason})`
    } catch (e) {
      const err = e as { code?: string; message?: string }
      if (err.code === 'HLV01' && /needs a reason/.test(err.message ?? '')) throw new InventoryError(400, 'reason_required')
      if (err.code === 'HLA01') throw new InventoryError(403, 'count_needs_pharmacist')
      refused(e, 'count_not_submitted')
    }
    // The terminals as they were when it was approved: the screen warns about any not synced since the sheet was
    // opened, and the audit keeps which ones they were.
    const after = { ...(await loadCount(t, c, before.id)), terminals: before.terminals }
    const unsynced = before.terminals.filter((k) => k.notSyncedSinceOpen).map((k) => k.terminalId)
    if (r!.replayed !== true) await audit(t, c, after, 'inventory.count_approved', { terminalsNotSyncedSinceOpen: unsynced }, reason ?? undefined)
    return after
  })
}

export async function rejectCount(deps: InventoryDeps, c: Caller, id: string, input: { reason: string }): Promise<CountView> {
  return decide(deps, c, id, 'reject_stock_count', 'inventory.count_rejected', 'count_not_submitted', input.reason)
}

export async function cancelCount(deps: InventoryDeps, c: Caller, id: string, input: { reason: string }): Promise<CountView> {
  return decide(deps, c, id, 'cancel_stock_count', 'inventory.count_cancelled', 'count_not_open', input.reason)
}

async function decide(deps: InventoryDeps, c: Caller, id: string, fn: 'reject_stock_count' | 'cancel_stock_count', action: string, stateCode: string, reasonIn: string): Promise<CountView> {
  const reason = reasonIn.trim()
  if (reason.length < 3 || reason.length > 200) throw new InventoryError(400, 'reason_required')
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const before = await loadCount(t, c, id)
    let r
    try {
      ;[r] =
        fn === 'reject_stock_count'
          ? await t`select replayed from reject_stock_count(${before.id}, ${c.userId}, ${reason})`
          : await t`select replayed from cancel_stock_count(${before.id}, ${c.userId}, ${reason})`
    } catch (e) {
      if ((e as { code?: string }).code === 'HLV01') throw new InventoryError(400, 'reason_required')
      refused(e, stateCode)
    }
    const after = await loadCount(t, c, before.id)
    if (r!.replayed !== true) await audit(t, c, after, action, {}, reason)
    return after
  })
}
