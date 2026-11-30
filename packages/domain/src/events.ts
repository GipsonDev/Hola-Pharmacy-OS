import { z } from 'zod'
import { UUID_PATTERN } from './ids.ts'

/**
 * Offline events are versioned so that events queued before an app upgrade
 * still replay after it (spec §11.4). Add a new schema version; never change
 * the meaning of an existing one.
 */

const uuid = z.string().regex(UUID_PATTERN, 'Expected a UUID')
const wholeUnits = z.number().int().positive()
const tzsAmount = z.number().int().nonnegative()

export const saleLineV1 = z.object({
  productId: z.string().min(1),
  batchId: z.string().min(1),
  packCode: z.string().min(1),
  packQuantity: wholeUnits,
  /** Base units = packQuantity × pack factor, computed on the terminal and re-checked on the server */
  baseUnits: wholeUnits,
  /** Price of ONE pack (packCode), in whole TZS. Line total = unitPrice × packQuantity. */
  unitPrice: tzsAmount,
  ruleVersion: z.number().int().positive(),
})

export const tenderV1 = z.object({
  method: z.enum(['Cash', 'M-Pesa', 'Airtel Money', 'Mixx by Yas', 'HaloPesa', 'Card', 'Bank transfer']),
  amount: tzsAmount,
  /** A typed reference is a claim, never a verified payment (spec §10.2) */
  claimedReference: z.string().max(64).nullable(),
})

export const saleCommittedV1 = z.object({
  type: z.literal('sale.committed'),
  schemaVersion: z.literal(1),
  eventId: uuid,
  terminalId: z.string().min(1),
  /** Monotonic per terminal; gaps are surfaced as action required (AC-23) */
  sequence: z.number().int().positive(),
  premisesId: z.string().min(1),
  registerShiftId: z.string().min(1),
  actorUserId: z.string().min(1),
  occurredAt: z.iso.datetime(),
  lines: z.array(saleLineV1).min(1),
  discount: tzsAmount,
  discountReason: z.string().nullable(),
  total: tzsAmount,
  tenders: z.array(tenderV1).min(1),
})

export type SaleCommittedV1 = z.infer<typeof saleCommittedV1>

export const offlineEvent = z.discriminatedUnion('type', [saleCommittedV1])
export type OfflineEvent = z.infer<typeof offlineEvent>
