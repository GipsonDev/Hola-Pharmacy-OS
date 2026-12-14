import { z } from 'zod'
import { UUID_PATTERN, type AppRole } from '@hola/domain'
import { canPostStock, canReleaseStock, movementLines, postingProblems, type PlacedLine, type PostingFacts, type StockDocument } from '@hola/rules'
import { withTenant, type Sql, type TransactionSql } from '@hola/db'
import type { Caller } from '../identity/caller.ts'
import { actorOf, appendAudit } from '../audit/service.ts'
import { credentialFactsOf } from '../credentials/service.ts'

/**
 * The posting service (Phase 2 Step 2.4, spec §7.1): the ONLY code that writes the stock ledger. It checks a
 * business document with packages/rules, then calls the database functions post_stock and reverse_stock_posting
 * (migration 0023), which hold the ledger's guarantees even if a check here were skipped. The API's role cannot
 * insert movements itself, and a test (ledger-writers.test.ts) fails if any other code calls those functions.
 *
 * No routes here: each business document gets its route in the step that owns it (counts in Step 2.5, receipts
 * in Phase 3, sales in Phase 4). This service enforces the floor every route shares (canPostStock): the role the
 * document needs, held at that premises. A sale is never posted through postStock: the sale flow (Phase 4) runs
 * the sale gates (premises activation, eligibility, professional authority) and posts it itself.
 */

export type InventoryDeps = { sql: Sql }

export class InventoryError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** The document line (from 1) the problem is on, when there is one. */
    readonly line?: number,
  ) {
    super(code)
  }
}

export type PostedMovement = {
  id: string
  lineNo: number
  movementType: string
  locationId: string
  batchId: string
  /** Signed whole base units: positive in, negative out. */
  quantity: number
  reversesMovementId: string | null
}

export type PostingResult = {
  postingId: string
  /** true when this answers a repeat of a request already posted (AC-18): nothing was posted again. */
  replayed: boolean
  documentType: string
  documentId: string
  reason: string | null
  /** ISO, UTC: the server's time, or the counter's for a replayed sale. */
  occurredAt: string
  postedAt: string
  reversesPostingId: string | null
  movements: PostedMovement[]
}

export type PostingRequest = {
  /** One per business event, chosen by the caller; a repeat with the same key returns the first posting. */
  idempotencyKey: string
  documentId: string
  document: StockDocument
}

// The service's input, checked at its boundary (a route passes the parsed body through; security review L5).
const id = z.string().min(1).max(64)
const text = z.string().min(1).max(200)
const quantity = z.number()
const placed = z.object({ batchId: id, locationId: id, quantity }).strict()
const moved = z.object({ batchId: id, quantity }).strict()
const placedLines = z.array(placed).max(1000)
const stockDocument = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('opening_stock'), lines: placedLines }).strict(),
  z.object({ kind: z.literal('purchase_receipt'), lines: placedLines }).strict(),
  z.object({ kind: z.literal('adjustment'), reason: z.string().max(400), lines: placedLines }).strict(),
  z.object({ kind: z.literal('quarantine'), reason: z.string().max(400), from: id, to: id, lines: z.array(moved).max(1000) }).strict(),
  z.object({ kind: z.literal('release'), reason: z.string().max(400), from: id, to: id, lines: z.array(moved).max(1000) }).strict(),
  z.object({ kind: z.literal('sale'), lines: placedLines }).strict(),
])
const postingRequest = z.object({ idempotencyKey: text, documentId: text, document: stockDocument }).strict()

const ISO = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
/** A time with its offset (Z or ±hh:mm): never read in the session's time zone (security review L2). */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/
const textOk = (s: unknown): s is string => typeof s === 'string' && s.length >= 1 && s.length <= 200
const isUuid = (s: string) => UUID_PATTERN.test(s)

/** The database's refusals (migration 0023), as API errors. Anything else is rethrown (a 500). */
function refused(e: unknown): never {
  switch ((e as { code?: string }).code) {
    case 'HLV01':
      throw new InventoryError(400, 'posting_invalid')
    case 'HLK01':
      throw new InventoryError(409, 'idempotency_key_reused')
    case 'HLN01':
      throw new InventoryError(409, 'insufficient_stock')
    case 'HLR01':
      throw new InventoryError(409, 'reversal_not_allowed')
    case 'HLT01':
    case 'HLA01': // professional authority missing (migration 0025)
      throw new InventoryError(403, 'not_permitted')
    case 'HLO01': // opening stock: once per batch and location, before the premises' first sale (0025)
      throw new InventoryError(409, 'opening_stock_not_allowed')
    case '22003': // a balance would overflow a Postgres integer
      throw new InventoryError(400, 'quantity_invalid')
    case '40P01': // deadlock, serialization failure: nothing was posted; the same request may be sent again
    case '40001':
      throw new InventoryError(503, 'posting_retry')
    default:
      throw e
  }
}

type LocationRow = { id: string; kind: string; sellable: boolean; premisesId: string | null; warehouseId: string | null }

/**
 * The locations and batches a document names, as this organization sees them (row-level security). Locations are
 * read FOR SHARE; the batches are locked by post_stock, which checks a released batch again (Step 2.5 reviews).
 */
async function factsFor(t: TransactionSql, doc: StockDocument) {
  const locationIds = [...new Set(doc.kind === 'quarantine' || doc.kind === 'release' ? [doc.from, doc.to] : doc.lines.map((l) => l.locationId))].filter(isUuid)
  const batchIds = [...new Set(doc.lines.map((l) => l.batchId))].filter(isUuid)
  const locations = locationIds.length
    ? ((await t`select id, kind, sellable, premises_id, warehouse_id from stock_locations where id = any(${locationIds}::uuid[]) order by id for share`).map((r) => ({
        id: r.id as string,
        kind: r.kind as string,
        sellable: r.sellable as boolean,
        premisesId: r.premises_id as string | null,
        warehouseId: r.warehouse_id as string | null,
      })) as LocationRow[])
    : []
  // Not locked here: post_stock locks the batches itself and checks a released batch again once they are locked.
  const batches = batchIds.length ? await t`select id, status, expiry::text as expiry from stock_batches where id = any(${batchIds}::uuid[])` : []
  const facts: PostingFacts = {
    locations: new Map(locations.map((l) => [l.id, { kind: l.kind, sellable: l.sellable, site: (l.premisesId ?? l.warehouseId)! }])),
    batches: new Map(batches.map((b) => [b.id as string, { status: b.status, expiry: b.expiry as string }])),
  }
  return { facts, locations: new Map(locations.map((l) => [l.id, l])) }
}

/** The location the document names first: its premises is the one the audit record names (security review L4). */
const firstLocation = (doc: StockDocument) => (doc.kind === 'quarantine' || doc.kind === 'release' ? doc.from : doc.lines[0]?.locationId)

async function loadPosting(t: TransactionSql, postingId: string, replayed: boolean): Promise<PostingResult> {
  const [p] = await t`select id, document_type, document_id, reason, reverses_posting_id,
      to_char(occurred_at at time zone 'UTC', ${ISO}) as occurred_at, to_char(posted_at at time zone 'UTC', ${ISO}) as posted_at
    from stock_postings where id = ${postingId}`
  const ms = await t`select id, line_no, movement_type, location_id, batch_id, quantity, reverses_movement_id
    from inventory_movements where posting_id = ${postingId} order by line_no`
  return {
    postingId: p!.id as string,
    replayed,
    documentType: p!.document_type as string,
    documentId: p!.document_id as string,
    reason: (p!.reason as string | null) ?? null,
    occurredAt: p!.occurred_at as string,
    postedAt: p!.posted_at as string,
    reversesPostingId: (p!.reverses_posting_id as string | null) ?? null,
    movements: ms.map((m) => ({
      id: m.id as string,
      lineNo: Number(m.line_no),
      movementType: m.movement_type as string,
      locationId: m.location_id as string,
      batchId: m.batch_id as string,
      quantity: Number(m.quantity),
      reversesMovementId: (m.reverses_movement_id as string | null) ?? null,
    })),
  }
}

/** The lines for post_stock. The API's client passes JSON through as text (see @hola/db drizzleDb), so it is sent with ::jsonb. */
const snake = (doc: StockDocument) =>
  movementLines(doc).map((l) => ({ movement_type: l.movementType, location_id: l.locationId, batch_id: l.batchId, quantity: l.quantity }))

/**
 * Posts a business document now, at the server's time. Checks it (postingProblems) and the caller's role at
 * each premises (canPostStock) first; a repeat of a request already posted returns that posting as it was, even
 * if the facts have changed since (AC-18: the original outcome stands).
 */
export async function postStock(deps: InventoryDeps, c: Caller, input: PostingRequest): Promise<PostingResult> {
  const parsed = postingRequest.safeParse(input)
  if (!parsed.success) throw new InventoryError(400, 'posting_invalid')
  const req = parsed.data as PostingRequest
  const doc = req.document
  if (doc.kind === 'sale') throw new InventoryError(400, 'posting_kind_not_allowed')
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const [prior] = await t`select id from stock_postings where idempotency_key = ${req.idempotencyKey}`
    let premisesId: string | null = null
    {
      // A repeat skips the business checks (the original outcome stands) but never the caller's permission
      // (security review of Step 2.5 PR A, L5).
      const { facts, locations } = await factsFor(t, doc)
      const problem = prior ? undefined : postingProblems(doc, facts, new Date())[0]
      if (problem) throw new InventoryError(400, problem.code, problem.line)
      if (doc.kind === 'release') {
        // Out of quarantine into sellable stock: the pharmacist in charge there, with their own credential (Step 2.5).
        const [{ day }] = (await t`select app_business_day()::text as day`) as unknown as [{ day: string }]
        const credentials = await credentialFactsOf(t, c.userId)
        if (![...locations.values()].every((l) => l.premisesId !== null && canReleaseStock(c.access, credentials, l.premisesId, day))) throw new InventoryError(403, 'not_permitted')
      } else if (![...locations.values()].every((l) => canPostStock(c.access, doc.kind, l.premisesId))) throw new InventoryError(403, 'not_permitted')
      premisesId = locations.get(firstLocation(doc) ?? '')?.premisesId ?? null
    }
    const reason = 'reason' in doc ? doc.reason.trim() : null
    let r
    try {
      ;[r] = await t`select posting_id, replayed from post_stock(${req.idempotencyKey}, ${doc.kind}, ${req.documentId}, ${c.userId},
        ${reason}, null, false, ${JSON.stringify(snake(doc))}::jsonb)`
    } catch (e) {
      refused(e)
    }
    const postingId = r!.posting_id as string
    const replayed = r!.replayed as boolean
    const result = await loadPosting(t, postingId, replayed)
    if (!replayed) {
      await appendAudit(t, c.organizationId, {
        ...actorOf(c),
        premisesId,
        action: 'inventory.posted',
        entityType: 'stock_posting',
        entityId: postingId,
        reason,
        after: { documentType: result.documentType, documentId: result.documentId, movements: result.movements },
      })
    }
    return result
  })
}

/**
 * Reverses a whole posting, once, with a reason (AC-14). The caller needs an approver role at every premises it
 * touched. A sale is never reversed here: a return or a void corrects it (Phase 4). Refused if it would take a
 * balance below zero (correct that with an adjustment instead).
 */
export async function reverseStock(
  deps: InventoryDeps,
  c: Caller,
  req: { idempotencyKey: string; postingId: string; reason: string },
): Promise<PostingResult> {
  if (!textOk(req.idempotencyKey)) throw new InventoryError(400, 'posting_invalid')
  const reason = typeof req.reason === 'string' ? req.reason.trim() : ''
  if (reason.length < 3 || reason.length > 200) throw new InventoryError(400, 'reason_required')
  if (typeof req.postingId !== 'string' || !isUuid(req.postingId)) throw new InventoryError(404, 'posting_not_found')
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const [original] = await t`select id, document_type from stock_postings where id = ${req.postingId}`
    if (!original) throw new InventoryError(404, 'posting_not_found')
    const [prior] = await t`select id from stock_postings where idempotency_key = ${req.idempotencyKey}`
    const touched = (
      await t`select distinct l.premises_id from inventory_movements m join stock_locations l on l.id = m.location_id
        where m.posting_id = ${req.postingId} order by l.premises_id`
    ).map((l) => (l.premises_id as string | null) ?? null)
    // A sale is corrected by a return or a void (Phase 4); a count by a new count (Step 2.5 PR B reviews).
    if (!prior && (original.document_type === 'sale' || original.document_type === 'stock_count')) throw new InventoryError(409, 'reversal_not_allowed')
    if (original.document_type === 'quarantine') {
      // Reversing a quarantine puts stock back into sellable stock: a release, by the pharmacist in charge there
      // (reviews of Step 2.5 PR A, H1; the database checks it too). Never at a warehouse.
      const [{ day }] = (await t`select app_business_day()::text as day`) as unknown as [{ day: string }]
      const credentials = await credentialFactsOf(t, c.userId)
      if (!touched.every((p) => p !== null && canReleaseStock(c.access, credentials, p, day))) throw new InventoryError(403, 'not_permitted')
    } else if (!touched.every((p) => canPostStock(c.access, 'reversal', p))) throw new InventoryError(403, 'not_permitted')
    let r
    try {
      ;[r] = await t`select posting_id, replayed from reverse_stock_posting(${req.idempotencyKey}, ${req.postingId}, ${c.userId}, ${reason})`
    } catch (e) {
      refused(e)
    }
    const postingId = r!.posting_id as string
    const replayed = r!.replayed as boolean
    const result = await loadPosting(t, postingId, replayed)
    if (!replayed) {
      await appendAudit(t, c.organizationId, {
        ...actorOf(c),
        premisesId: touched[0] ?? null,
        action: 'inventory.reversed',
        entityType: 'stock_posting',
        entityId: postingId,
        reason,
        after: { reversesPostingId: req.postingId, reversedDocumentType: original.document_type, movements: result.movements },
      })
    }
    return result
  })
}

/**
 * Posts a sale that already happened at an offline counter, inside sync replay's own transaction (Phase 4/5).
 * The idempotency key is the sale event's id: the database posts it only for a sale event recorded in
 * offline_sync_events with the same time, actor and premises. It keeps the counter's time and may take a balance
 * below zero: the sale is kept and the shortfall shows in negative_stock_exceptions (spec §7.4). Sync replay
 * decides whether the sale stands (decideSale) before this.
 *
 * Call it once per transaction (one sync event per transaction), and write that event's other audit records
 * after it: the balances are locked in one order within a posting, and the audit chain's lock is taken last, so
 * two replays cannot deadlock (security review M7). A deadlock that does happen is answered 503 posting_retry.
 */
export async function postReplayedSale(
  t: TransactionSql,
  actor: { organizationId: string; userId: string; role?: AppRole | null; terminalId?: string | null; correlationId?: string | null },
  req: { eventId: string; documentId: string; occurredAt: string; lines: PlacedLine[] },
): Promise<PostingResult> {
  if (!textOk(req.eventId) || !textOk(req.documentId)) throw new InventoryError(400, 'posting_invalid')
  if (!ISO_WITH_OFFSET.test(req.occurredAt) || Number.isNaN(Date.parse(req.occurredAt))) throw new InventoryError(400, 'posting_invalid')
  if (!placedLines.safeParse(req.lines).success) throw new InventoryError(400, 'posting_invalid')
  const lines = snake({ kind: 'sale', lines: req.lines })
  let r
  try {
    ;[r] = await t`select posting_id, replayed from post_stock(${req.eventId}, 'sale', ${req.documentId}, ${actor.userId},
      null, ${req.occurredAt}::timestamptz, true, ${JSON.stringify(lines)}::jsonb)`
  } catch (e) {
    refused(e)
  }
  const postingId = r!.posting_id as string
  const replayed = r!.replayed as boolean
  const result = await loadPosting(t, postingId, replayed)
  if (!replayed) {
    // The premises comes from the posting, which the database matched to the recorded sale event (review N3).
    const [site] = await t`select l.premises_id from inventory_movements m join stock_locations l on l.id = m.location_id
      where m.posting_id = ${postingId} order by m.line_no limit 1`
    await appendAudit(t, actor.organizationId, {
      actorUserId: actor.userId,
      actorRole: actor.role ?? null,
      terminalId: actor.terminalId ?? null,
      premisesId: (site?.premises_id as string | null) ?? null,
      correlationId: actor.correlationId ?? null,
      action: 'inventory.posted',
      entityType: 'stock_posting',
      entityId: postingId,
      after: { documentType: 'sale', documentId: req.documentId, replayed: true, movements: result.movements },
    })
  }
  return result
}
