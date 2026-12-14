import type { BatchStatus } from '@hola/domain'
import { locationBuckets, type StockBuckets } from '@hola/rules'
import { withTenant } from '@hola/db'
import type { Caller } from '../identity/caller.ts'
import { productLabels } from '../catalogue/sale-facts.ts'
import { getPremises, OrgError } from '../organization/service.ts'
import { locationsHiddenFrom } from './counts.ts'
import { InventoryError, type InventoryDeps } from './posting.ts'

/**
 * What a premises holds, by batch and location, in the five columns of V2.1 §12 (AC-07): physical = available +
 * reserved + quarantined + expired for every row (locationBuckets). Stock in a quarantine location is
 * quarantined; a blocked batch is quarantined everywhere; an expired one is expired. A negative balance (an offline
 * sale the server did not know about, spec §7.4) is shown as such, with physical 0: an exception to resolve.
 * Any staff member who may view the premises reads it.
 */

export type InventoryRow = {
  product: { id: string; productNumber: number; genericName: string; strength: string | null; dosageForm: string | null; baseUnit: string; demo: boolean }
  batch: { id: string; batchNumber: string; expiry: string; status: BatchStatus }
  location: { id: string; name: string; kind: string; sellable: boolean }
  /** Whole base units as the ledger has them; below zero is an exception to resolve (negative_stock_exceptions). Null: hidden for a count. */
  onHand: number | null
  reserved: number | null
  buckets: StockBuckets | null
  /** The caller is counting this location (an undecided count): its quantities are withheld from them (blind count, Step 2.5 PR B). */
  hiddenForCount: boolean
}

export type PremisesInventory = { premises: { id: string; name: string }; at: string; rows: InventoryRow[] }

export async function premisesInventory(deps: InventoryDeps, c: Caller, premisesId: string): Promise<PremisesInventory> {
  let premises
  try {
    premises = await getPremises(deps.sql, c, premisesId)
  } catch (e) {
    if (e instanceof OrgError) throw new InventoryError(e.status, e.status === 404 ? 'premises_not_found' : 'not_permitted')
    throw e
  }
  return withTenant(deps.sql, c.organizationId, async (t) => {
    const at = new Date()
    const rows = await t`select b.on_hand, b.reserved, l.id as location_id, l.name as location_name, l.kind, l.sellable,
        s.id as batch_id, s.product_id, s.batch_number, s.expiry::text as expiry, s.status
      from stock_balances b
      join stock_locations l on l.id = b.location_id
      join stock_batches s on s.id = b.batch_id
      where l.premises_id = ${premisesId} and (b.on_hand <> 0 or b.reserved <> 0)
      order by s.product_id, s.expiry, s.batch_number, l.name`
    const labels = await productLabels(t, rows.map((r) => r.product_id as string))
    const counting = await locationsHiddenFrom(t, c.access)
    return {
      premises: { id: premises.id, name: premises.name },
      at: at.toISOString(),
      rows: rows.map((r) => {
        const batch = { id: r.batch_id as string, batchNumber: r.batch_number as string, expiry: r.expiry as string, status: r.status as BatchStatus }
        const location = { id: r.location_id as string, name: r.location_name as string, kind: r.kind as string, sellable: r.sellable === true || r.sellable === 't' }
        const onHand = Number(r.on_hand)
        const reserved = Number(r.reserved)
        const hidden = counting.has(location.id)
        return {
          product: { id: r.product_id as string, ...labels.get(r.product_id as string)! },
          batch,
          location,
          onHand: hidden ? null : onHand,
          reserved: hidden ? null : reserved,
          buckets: hidden ? null : locationBuckets({ onHand, reserved }, batch, location, at),
          hiddenForCount: hidden,
        }
      }),
    }
  })
}
