import type { BatchStatus, PremisesCategory, ProductLifecycle, RuleVersion } from '@hola/domain'
import { productEligibility, ruleVersionInForce } from './eligibility.ts'
import { businessDay } from './sync-actor.ts'

/**
 * Sync replay re-checks each line of a sale made at an offline counter (Phase 2 Step 2.4 PR B, decided
 * 14 Dec 2026). The sale already happened, so any issue sends it to review (review_required), never rejected.
 *
 * When each fact is judged:
 * - At the time of the sale (the server keeps these with dates): the rule version in force and the premises
 *   type it permits (AC-05); whether the line names that version; a prescription or controlled medicine, which
 *   the counter must not sell offline while no approved offline policy exists (spec §11.3 offline matrix: default
 *   deny); whether the batch had already expired on the sale's business day in Dar es Salaam (AC-07).
 * - At replay (kept only as they are now): the product's lifecycle (suspended or withdrawn while offline); a rule
 *   version suspended since; whether the premises stocks the product and, for a restricted one, whether it is
 *   authorized in the range under the version used (AC-31); the batch's status (recalled or quarantined since,
 *   AC-07); the batch, product and pack belonging together and base units = pack quantity × factor (AC-09; pack
 *   factors are frozen once a product is approved, so the factor now is the factor then).
 */

/** The parts of an offline sale line (SaleCommittedV1) the replay checks. */
export type ReplayedSaleLine = {
  productId: string
  batchId: string
  packCode: string
  packQuantity: number
  baseUnits: number
  ruleVersion: number
}

/** What the server knows now about a line's product and batch; undefined when it does not know them. */
export type SaleLineFacts = {
  product:
    | {
        lifecycle: ProductLifecycle
        /** This premises stocks the product now (an active range entry). */
        inAssortment: boolean
        /** The rule version number it is authorized under in this premises' range now, or null (AC-31). */
        rangeAuthorizedVersion: number | null
        ruleVersions: ReadonlyArray<RuleVersion>
        /** retiredOn: ISO date or null. */
        packs: ReadonlyArray<{ code: string; factor: number; retiredOn: string | null }>
      }
    | undefined
  batch: { productId: string; status: BatchStatus; expiry: string } | undefined
}

/** The reasons a replayed line needs review, in English; empty when it was and is in order. */
export function saleLineIssues(
  line: ReplayedSaleLine,
  facts: SaleLineFacts,
  ctx: { premisesCategory: PremisesCategory; occurredAt: Date; replayedAt: Date },
): string[] {
  const issues: string[] = []
  const { product, batch } = facts
  if (!product) issues.push('The product is not in this organization\'s catalogue')
  else {
    if (product.lifecycle !== 'Active') issues.push(`The product is ${product.lifecycle} in the catalogue now`)
    if (!product.inAssortment) issues.push('This premises does not stock the product now')
    const rule = ruleVersionInForce(product.ruleVersions, line.productId, ctx.occurredAt)
    // A suspension is kept only as it is now: say so, and judge the sale day as if the version were still approved
    // (compliance review of Step 2.4 PR B: never report it as if the counter sold under a suspension).
    if (rule?.status === 'Suspended') issues.push(`Rule version ${rule.version} is suspended now`)
    const asApproved = product.ruleVersions.map((v) => (v.status === 'Suspended' ? { ...v, status: 'Approved' as const } : v))
    // The dated checks, as the counter had to make them offline that day. Lifecycle, range and authorization are
    // judged at replay (above and below), so they are taken as met here.
    const atSale = productEligibility({
      productId: line.productId,
      productLifecycle: 'Active',
      premises: { category: ctx.premisesCategory },
      inAssortment: true,
      rangeAuthorizedVersion: rule?.version ?? null,
      ruleVersions: asApproved,
      online: false,
      at: ctx.occurredAt,
    })
    if (atSale.status === 'notClassified') issues.push('No approved rule version was in force on the day of the sale')
    else if (atSale.status === 'notPermittedAtOutlet') issues.push(`Rule version ${atSale.ruleVersion} did not permit a ${ctx.premisesCategory} on the day of the sale`)
    else if (atSale.status === 'blockedOffline')
      issues.push('Prescription or controlled medicine sold with no approved offline policy: pharmacist review required')
    else if (atSale.status !== 'eligible') issues.push(`On the day of the sale: ${atSale.reason}`)
    if (rule && rule.version !== line.ruleVersion) issues.push(`The sale recorded rule version ${line.ruleVersion}, but version ${rule.version} was in force when it happened`)
    if (rule && (rule.prescriptionRequired || rule.controlled) && product.rangeAuthorizedVersion !== rule.version)
      issues.push(
        product.rangeAuthorizedVersion === null
          ? `The product is not authorized in this premises' range now (rule version ${rule.version} needs it)`
          : `The product is authorized in this premises' range under rule version ${product.rangeAuthorizedVersion} now, not under version ${rule.version} used by the sale`,
      )
  }

  if (!batch) issues.push('The batch is not known in this organization')
  else if (batch.productId !== line.productId) issues.push('The batch is of another product')
  else {
    // Expired from the start of its expiry day in Dar es Salaam, as credentials are (compliance review L1).
    if (batch.expiry <= businessDay(ctx.occurredAt)) issues.push(`The batch had expired when it was sold (expiry ${batch.expiry})`)
    if (batch.status !== 'Available') issues.push(`The batch is ${batch.status} now`)
  }

  if (product) {
    const saleDay = businessDay(ctx.occurredAt)
    const pack = product.packs.find((p) => p.code === line.packCode && (p.retiredOn === null || p.retiredOn > saleDay))
    if (!pack) issues.push(`Pack ${line.packCode} is not a pack of this product`)
    else if (pack.factor * line.packQuantity !== line.baseUnits)
      issues.push(`${line.packQuantity} × ${line.packCode} is ${pack.factor * line.packQuantity} base units, but the line says ${line.baseUnits}`)
  }
  return issues
}
