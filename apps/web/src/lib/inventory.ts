import type { BatchStatus } from '@hola/domain'
import type { StockBuckets } from '@hola/rules'
import { api } from './api.ts'

/**
 * Shapes of /v1/inventory (Phase 2 Step 2.5). The screens show what the API answers: the five columns come from
 * the API (locationBuckets), never worked out here, and a location the caller is counting arrives with no
 * quantities (blind count). The API decides every change; the screens only offer what it would allow.
 */
export type InventoryRow = {
  product: { id: string; productNumber: number; genericName: string; strength: string | null; dosageForm: string | null; baseUnit: string; demo: boolean }
  batch: { id: string; batchNumber: string; expiry: string; status: BatchStatus }
  location: { id: string; name: string; kind: string; sellable: boolean }
  /** Below zero: an exception to resolve. Null: hidden for a count. */
  onHand: number | null
  reserved: number | null
  buckets: StockBuckets | null
  hiddenForCount: boolean
}
export type PremisesInventory = { premises: { id: string; name: string }; at: string; rows: InventoryRow[] }

export type Batch = {
  id: string
  productId: string
  batchNumber: string
  expiry: string
  status: BatchStatus
  statusReason: string | null
  statusChangedAt: string | null
  createdAt: string
}
export type BatchHolding = { premisesId: string | null; warehouseId: string | null; locationId: string; locationName: string; onHand: number | null; hiddenForCount: boolean }
export type BatchHistoryEntry = {
  fromStatus: BatchStatus | null
  toStatus: BatchStatus
  changedBy: string | null
  reason: string | null
  reference: string | null
  credentialIds: string[] | null
  changedAt: string
}
export type BatchDetail = Batch & { holdings: BatchHolding[]; history: BatchHistoryEntry[] }

/** The stock documents these screens post (adjustments are not offered: decided 15 Dec 2026). */
export type ScreenDocument =
  | { kind: 'opening_stock'; lines: Array<{ batchId: string; locationId: string; quantity: number }> }
  | { kind: 'quarantine' | 'release'; reason: string; from: string; to: string; lines: Array<{ batchId: string; quantity: number }> }

/** Query keys: a posting or a status change reloads the inventory and the batch pages. */
export const INVENTORY = ['inventory']
export const inventoryKey = (premisesId: string) => [...INVENTORY, 'premises', premisesId]
export const batchKey = (batchId: string) => [...INVENTORY, 'batch', batchId]

const I = '/v1/inventory'
const enc = encodeURIComponent

export const inventory = {
  premises: (premisesId: string) => api<PremisesInventory>(`${I}/premises/${enc(premisesId)}`),
  batch: (batchId: string) => api<BatchDetail>(`${I}/batches/${enc(batchId)}`),
  /** Creates the batch, or returns it if this product already has one with that number and expiry. */
  createBatch: (b: { productId: string; batchNumber: string; expiry: string }) => api<{ batch: Batch; created: boolean }>(`${I}/batches`, { body: b }),
  changeStatus: (batchId: string, b: { idempotencyKey: string; from: BatchStatus; to: BatchStatus; reason: string; reference: string | null }) =>
    api<unknown>(`${I}/batches/${enc(batchId)}/status`, { body: b }),
  /** One posting; the same idempotency key again returns the first posting and posts nothing twice. */
  post: (idempotencyKey: string, document: ScreenDocument) => api<unknown>(`${I}/postings`, { body: { idempotencyKey, documentId: idempotencyKey, document } }),
}
