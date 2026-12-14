import { UUID_PATTERN, type BatchStatus } from '@hola/domain'
import type { SaleLineFacts } from '@hola/rules'
import type { TransactionSql } from '@hola/db'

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
