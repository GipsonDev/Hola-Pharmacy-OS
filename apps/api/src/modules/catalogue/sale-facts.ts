import { UUID_PATTERN, type ProductLifecycle } from '@hola/domain'
import type { SaleLineFacts } from '@hola/rules'
import type { TransactionSql } from '@hola/db'
import { stocksOf } from './pricing.ts'
import { ruleVersionsOf } from './rule-versions.ts'

/**
 * What the catalogue knows now about the products of a replayed offline sale at a premises (Phase 2 Step 2.4
 * PR B): lifecycle, whether the premises stocks each and under which rule version it is authorized in the range
 * (AC-31), all its rule versions (dated, so the one in force at the sale is known) and its packs. For sync replay
 * (saleLineIssues), which must not read the catalogue's tables itself. Runs in the caller's tenant transaction
 * (withTenant): products this organization does not have are absent (row-level security). A fixed number of
 * queries, whatever the number of products.
 */
export async function saleProductFacts(
  t: TransactionSql,
  premisesId: string,
  productIds: ReadonlyArray<string>,
): Promise<Map<string, NonNullable<SaleLineFacts['product']>>> {
  const wanted = [...new Set(productIds)].filter((id) => UUID_PATTERN.test(id))
  if (wanted.length === 0) return new Map()
  const products = await t`select id, lifecycle from master_products where id = any(${wanted}::uuid[])`
  const found = products.map((p) => p.id as string)
  if (found.length === 0) return new Map()
  const versions = await ruleVersionsOf(t, found)
  const packs = await t`select product_id, code, factor, retired_on::text as retired_on from product_packs where product_id = any(${found}::uuid[])`
  const range = await stocksOf(t, premisesId, found)
  return new Map(
    products.map((p) => {
      const id = p.id as string
      return [
        id,
        {
          lifecycle: p.lifecycle as ProductLifecycle,
          ...range.get(id)!,
          ruleVersions: versions.filter((v) => v.productId === id),
          packs: packs
            .filter((k) => k.product_id === id)
            .map((k) => ({ code: k.code as string, factor: Number(k.factor), retiredOn: (k.retired_on as string | null) ?? null })),
        },
      ]
    }),
  )
}
