import type { AppRole, BatchStatus } from '@hola/domain'
import { canApprove } from './access.ts'
import { pharmacistInChargeAt, type CredentialFacts } from './credentials.ts'
import type { StaffAccess } from './identity.ts'
import { stockBuckets } from './stock.ts'

/**
 * Stock documents and the ledger movements they post (spec §7.1, Phase 2 Step 2.4). Quantities are whole base
 * units (spec §6.4): a pack is converted with uom.baseUnits before it reaches a document, so a pack break never
 * changes the ledger and a sale keeps the batch it was taken from (AC-09).
 *
 * The posting service (apps/api modules/inventory) checks a document with postingProblems, then hands
 * movementLines to the database function post_stock, which checks tenancy, signs and stock again.
 */

/** A line placing whole base units of a batch at a location. */
export type PlacedLine = { batchId: string; locationId: string; quantity: number }
/** A line moving whole base units of a batch between the document's two locations. */
export type MovedLine = { batchId: string; quantity: number }

export type StockDocument =
  /** Stock counted when a premises starts using the system (opening stock import comes later). */
  | { kind: 'opening_stock'; lines: PlacedLine[] }
  /** Goods received from a supplier (Phase 3 adds the goods receipt, supplier, PO and cost). */
  | { kind: 'purchase_receipt'; lines: PlacedLine[] }
  /** A correction found outside a count, with a reason; quantity is signed. Approval comes with counts (Step 2.5). */
  | { kind: 'adjustment'; reason: string; lines: PlacedLine[] }
  | { kind: 'quarantine'; reason: string; from: string; to: string; lines: MovedLine[] }
  | { kind: 'release'; reason: string; from: string; to: string; lines: MovedLine[] }
  /** Base units taken by a sale (Phase 4 builds the sale; eligibility is checked there before posting). */
  | { kind: 'sale'; lines: PlacedLine[] }

export type StockDocumentKind = StockDocument['kind']

export type MovementType = 'purchase_receipt' | 'sale' | 'adjustment' | 'quarantine' | 'release'

/** One ledger movement: signed whole base units, positive in, negative out. */
export type MovementLine = { movementType: MovementType; locationId: string; batchId: string; quantity: number }

/** The most lines one posting may have (the database refuses more too). */
export const MAX_POSTING_LINES = 500
/** inventory_movements.quantity is a Postgres integer. */
const MAX_QUANTITY = 2 ** 31 - 1

export function movementLines(doc: StockDocument): MovementLine[] {
  switch (doc.kind) {
    case 'opening_stock':
      return doc.lines.map((l) => ({ movementType: 'adjustment', locationId: l.locationId, batchId: l.batchId, quantity: l.quantity }))
    case 'purchase_receipt':
      return doc.lines.map((l) => ({ movementType: 'purchase_receipt', locationId: l.locationId, batchId: l.batchId, quantity: l.quantity }))
    case 'adjustment':
      return doc.lines.map((l) => ({ movementType: 'adjustment', locationId: l.locationId, batchId: l.batchId, quantity: l.quantity }))
    case 'sale':
      return doc.lines.map((l) => ({ movementType: 'sale', locationId: l.locationId, batchId: l.batchId, quantity: -l.quantity }))
    case 'quarantine':
    case 'release':
      return doc.lines.flatMap((l) => [
        { movementType: doc.kind, locationId: doc.from, batchId: l.batchId, quantity: -l.quantity },
        { movementType: doc.kind, locationId: doc.to, batchId: l.batchId, quantity: l.quantity },
      ])
  }
}

export type PostingProblemCode =
  | 'lines_invalid'
  | 'quantity_invalid'
  | 'reason_required'
  | 'location_unknown'
  | 'batch_unknown'
  | 'location_not_allowed'
  | 'batch_not_sellable'

/** `line` counts from 1, as the user sees the document; absent for a problem with the whole document. */
export type PostingProblem = { code: PostingProblemCode; line?: number }

export type PostingFacts = {
  /** `site`: the premises or warehouse the location belongs to. */
  locations: ReadonlyMap<string, { kind: string; sellable: boolean; site: string }>
  batches: ReadonlyMap<string, { status: BatchStatus; expiry: string }>
}

/** Available and unexpired at `at`: what may be sold, or released back to sellable stock (AC-07). */
function batchSellable(b: { status: BatchStatus; expiry: string }, at: Date): boolean {
  return stockBuckets({ physical: 1, reserved: 0, status: b.status, expiry: b.expiry }, at).available > 0
}

const reasonOk = (reason: string) => {
  const r = reason.trim()
  return r.length >= 3 && r.length <= 200
}

/** Whole base units: positive, or (for an adjustment) non-zero; within a Postgres integer. */
function quantityOk(q: number, signed: boolean): boolean {
  return Number.isSafeInteger(q) && Math.abs(q) <= MAX_QUANTITY && (signed ? q !== 0 : q > 0)
}

/** The business checks of a stock document, before it is posted. An empty list means it may be posted. */
export function postingProblems(doc: StockDocument, facts: PostingFacts, at: Date): PostingProblem[] {
  const problems: PostingProblem[] = []
  if (doc.lines.length === 0 || doc.lines.length > MAX_POSTING_LINES) return [{ code: 'lines_invalid' }]
  if ((doc.kind === 'adjustment' || doc.kind === 'quarantine' || doc.kind === 'release') && !reasonOk(doc.reason)) problems.push({ code: 'reason_required' })

  if (doc.kind === 'quarantine' || doc.kind === 'release') {
    const from = facts.locations.get(doc.from)
    const to = facts.locations.get(doc.to)
    if (!from || !to) problems.push({ code: 'location_unknown' })
    else {
      // Quarantine: sellable stock into a quarantine location. Release: back out of one into sellable stock.
      const [sellable, held] = doc.kind === 'quarantine' ? [from, to] : [to, from]
      // Within one premises or warehouse: moving stock between sites is a transfer (security review of Step 2.4).
      if (doc.from === doc.to || from.site !== to.site || !sellable.sellable || held.kind !== 'Quarantine') problems.push({ code: 'location_not_allowed' })
    }
    doc.lines.forEach((l, i) => {
      const line = i + 1
      if (!quantityOk(l.quantity, false)) problems.push({ code: 'quantity_invalid', line })
      const batch = facts.batches.get(l.batchId)
      if (!batch) problems.push({ code: 'batch_unknown', line })
      else if (doc.kind === 'release' && !batchSellable(batch, at)) problems.push({ code: 'batch_not_sellable', line })
    })
    return problems
  }

  doc.lines.forEach((l, i) => {
    const line = i + 1
    if (!quantityOk(l.quantity, doc.kind === 'adjustment')) problems.push({ code: 'quantity_invalid', line })
    const location = facts.locations.get(l.locationId)
    const batch = facts.batches.get(l.batchId)
    if (!location) problems.push({ code: 'location_unknown', line })
    if (!batch) problems.push({ code: 'batch_unknown', line })
    if (!location || !batch) return
    if (location.kind === 'In transit') problems.push({ code: 'location_not_allowed', line })
    // Stock leaves a quarantine location only by a release, by the pharmacist in charge (reviews of Step 2.5 PR A).
    else if (doc.kind === 'adjustment' && location.kind === 'Quarantine') problems.push({ code: 'location_not_allowed', line })
    else if (doc.kind === 'sale') {
      if (!location.sellable) problems.push({ code: 'location_not_allowed', line })
      else if (!batchSellable(batch, at)) problems.push({ code: 'batch_not_sellable', line })
    }
  })
  return problems
}

/** Roles that may approve a stock adjustment (spec §5.2 'stock.adjust'): the Owner, a General Manager, the Superintendent / PIC. */
const STOCK_APPROVERS: ReadonlyArray<AppRole> = (['Owner', 'General Manager', 'Superintendent / PIC'] as const).filter((r) => canApprove(r, 'stock.adjust'))

/**
 * Who may post each kind of stock document, and reverse a posting (Phase 2 Step 2.4 security review, decided
 * 14 Dec 2026): the floor every route shares. Adjustments, opening stock, release from quarantine and reversals
 * need an approver role; receiving and quarantining stock also the Inventory Officer. A sale is posted only by the
 * sale flow (Phase 4), never through this.
 */
const POSTERS: Readonly<Record<StockDocumentKind | 'reversal', ReadonlyArray<AppRole>>> = {
  opening_stock: STOCK_APPROVERS,
  adjustment: STOCK_APPROVERS,
  // Releasing stock out of a quarantine location is a professional decision: canReleaseStock (Step 2.5).
  release: [],
  reversal: STOCK_APPROVERS,
  purchase_receipt: [...STOCK_APPROVERS, 'Inventory Officer'],
  quarantine: [...STOCK_APPROVERS, 'Inventory Officer'],
  sale: [],
}

/**
 * Whether `s` may post `kind` at a site: a role allowed for it, held AT that premises (not anywhere: see backlog
 * on rolesAtPremises), or the Owner. A warehouse (premisesId null) is the Owner's for now.
 */
export function canPostStock(s: StaffAccess, kind: StockDocumentKind | 'reversal', premisesId: string | null): boolean {
  const allowed = POSTERS[kind]
  return s.assignments.some(
    (a) => allowed.includes(a.role) && (a.role === 'Owner' ? a.premisesId === null : premisesId !== null && a.premisesId === premisesId),
  )
}

/**
 * Who may release stock out of a quarantine location back into sellable stock (Step 2.5, decided 14 Dec 2026,
 * provisional until the superintendent pharmacist signs off): the pharmacist in charge at that premises, never
 * an app role alone (non-negotiable 6). Replaces canPostStock for 'release'.
 */
export function canReleaseStock(staff: StaffAccess, credentials: ReadonlyArray<CredentialFacts>, premisesId: string, today: string): boolean {
  return pharmacistInChargeAt(staff, credentials, premisesId, today)
}
