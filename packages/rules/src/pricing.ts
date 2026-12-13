import type { PremisesCategory, ProductCategory, RuleVersion, TaxCode } from '@hola/domain'
import { credentialIsValid, type CredentialFacts } from './credentials.ts'
import { ruleVersionInForce } from './eligibility.ts'
import { businessDay } from './sync-actor.ts'
import type { StaffAccess } from './identity.ts'
import { canEditPremises } from './organization.ts'

/**
 * Premises assortment, prices and tax codes (V2.1 §3, spec §6.2; Phase 2 Step 2.3; decided 8 Dec 2026).
 * - Each pack has its own price in whole TZS; a price is never derived from another pack.
 * - An organization price applies everywhere; a premises price overrides it at that premises until the
 *   premises goes back to the organization price (an entry that "follows the organization").
 * - Price entries are never changed: a new entry starts today or later (Dar es Salaam business day); the
 *   latest start on or before a day applies, and for the same start the newest entry wins (a same-day
 *   correction). An entry may be cancelled only before it starts.
 * - A product is sold at a premises only if that premises stocks it (an active assortment row).
 */

export type PriceEntry = {
  id: string
  /** null: the organization price */
  premisesId: string | null
  packId: string
  /** Whole TZS; null only when the entry sends the premises back to the organization price */
  priceTzs: number | null
  followsOrganization: boolean
  /** YYYY-MM-DD */
  effectiveFrom: string
  status: 'Active' | 'Cancelled'
  /** ISO time, server's */
  createdAt: string
}

export type ResolvedPrice = { priceTzs: number; entryId: string; source: 'premises' | 'organization'; effectiveFrom: string }

const latest = (entries: ReadonlyArray<PriceEntry>): PriceEntry | undefined =>
  [...entries].sort(
    (a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  )[0]

/** The price of `packId` at `premisesId` on `day` (YYYY-MM-DD), or null: a pack without a price is not sold. */
export function resolvePrice(entries: ReadonlyArray<PriceEntry>, q: { packId: string; premisesId: string; day: string }): ResolvedPrice | null {
  const live = entries.filter((e) => e.packId === q.packId && e.status === 'Active' && e.effectiveFrom <= q.day)
  const local = latest(live.filter((e) => e.premisesId === q.premisesId))
  if (local && !local.followsOrganization && local.priceTzs !== null) {
    return { priceTzs: local.priceTzs, entryId: local.id, source: 'premises', effectiveFrom: local.effectiveFrom }
  }
  const org = latest(live.filter((e) => e.premisesId === null))
  if (!org || org.priceTzs === null) return null
  return { priceTzs: org.priceTzs, entryId: org.id, source: 'organization', effectiveFrom: org.effectiveFrom }
}

/** The organization price of `packId` on `day`, whatever any premises charges (the price list's own view). */
export function organizationPrice(entries: ReadonlyArray<PriceEntry>, q: { packId: string; day: string }): ResolvedPrice | null {
  const org = latest(entries.filter((e) => e.premisesId === null && e.packId === q.packId && e.status === 'Active' && e.effectiveFrom <= q.day))
  if (!org || org.priceTzs === null) return null
  return { priceTzs: org.priceTzs, entryId: org.id, source: 'organization', effectiveFrom: org.effectiveFrom }
}

export type PriceEntryState = 'current' | 'scheduled' | 'replaced' | 'cancelled'

/**
 * Where an entry stands on `today`, among the entries of its own scope (the organization, or one premises)
 * and pack: the one that applies now, one waiting for its start, one a later entry replaced, or cancelled.
 */
export function priceEntryState(entries: ReadonlyArray<PriceEntry>, e: PriceEntry, today: string): PriceEntryState {
  if (e.status === 'Cancelled') return 'cancelled'
  if (e.effectiveFrom > today) return 'scheduled'
  const now = latest(entries.filter((x) => x.premisesId === e.premisesId && x.packId === e.packId && x.status === 'Active' && x.effectiveFrom <= today))
  return now?.id === e.id ? 'current' : 'replaced'
}

/** The highest price accepted for one pack: a guard against a mistyped amount, not a business limit. */
export const MAX_PRICE_TZS = 1_000_000_000

export type PriceProblem = 'price_not_whole' | 'price_not_positive' | 'price_too_high' | 'price_effective_from_past'

/** Every problem with a new price entry; `today` is the business day. */
export function priceProblems(p: { priceTzs: number; effectiveFrom: string }, today: string): PriceProblem[] {
  const problems: PriceProblem[] = []
  if (!Number.isSafeInteger(p.priceTzs)) problems.push('price_not_whole')
  else if (p.priceTzs <= 0) problems.push('price_not_positive')
  else if (p.priceTzs > MAX_PRICE_TZS) problems.push('price_too_high')
  if (p.effectiveFrom < today) problems.push('price_effective_from_past')
  return problems
}

/** Only an entry that has not started can be cancelled: a price that applied stays in the history. */
export function canCancelPrice(e: Pick<PriceEntry, 'status' | 'effectiveFrom'>, today: string): boolean {
  return e.status === 'Active' && e.effectiveFrom > today
}

export type RangeWarning = 'range_no_rule_version' | 'range_rule_suspended' | 'range_not_permitted_here'

/**
 * Why a product in a premises' range still cannot be sold there under the rule version in force on `at`, or
 * null. A warning only: a range may be set up before a version is approved, and the sale check
 * (productEligibility) refuses the sale whatever the range says (compliance review of Step 2.3).
 */
export function rangeWarning(versions: ReadonlyArray<RuleVersion>, productId: string, category: PremisesCategory, at: Date): RangeWarning | null {
  const rule = ruleVersionInForce(versions, productId, at)
  if (!rule) return 'range_no_rule_version'
  if (rule.status === 'Suspended') return 'range_rule_suspended'
  if (!rule.permittedCategories.includes(category)) return 'range_not_permitted_here'
  return null
}

const restricted = (v: RuleVersion) => v.prescriptionRequired || v.controlled === true

/**
 * The rule version a pharmacist's authorization in a range must name now (V2.1 §17, AC-31; provisional, 13 Dec
 * 2026): the approved version in force when it requires a prescription or is controlled; otherwise the next
 * approved restricted one starting later, so a pharmacist can authorize before it applies. Null when none needs it.
 * The sale check (productEligibility) accepts an authorization only under the version in force on the day.
 */
export function rangeAuthorizationTarget(versions: ReadonlyArray<RuleVersion>, productId: string, at: Date): RuleVersion | null {
  const now = ruleVersionInForce(versions, productId, at)
  if (now?.status === 'Approved' && restricted(now)) return now
  const day = businessDay(at)
  const later = versions
    .filter((v) => v.productId === productId && v.status === 'Approved' && v.effectiveFrom > day && restricted(v))
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.version - b.version)
  return later[0] ?? null
}

/** Whether a product in a range needs a pharmacist's authorization there (rangeAuthorizationTarget). */
export function needsPharmacistAuthorization(versions: ReadonlyArray<RuleVersion>, productId: string, at: Date): boolean {
  return rangeAuthorizationTarget(versions, productId, at) !== null
}

/**
 * Who authorizes, or withdraws an authorization of, a prescription or controlled medicine in a premises' range
 * (decided 8 Dec 2026, provisional; V2.1 §17, AC-31): a Superintendent / PIC **at that premises** holding their
 * own valid, verified Pharmacist credential **recorded at that premises**, as for restricted dispensing. An Owner
 * or General Manager never does by that role, nor a pharmacist in charge at another premises (non-negotiable 6).
 * An ADDO Dispenser credential does not count (pending the pharmacist's answer). Mirrored by migration 0022.
 */
export function canAuthorizeRangeMedicine(staff: StaffAccess, credentials: ReadonlyArray<CredentialFacts>, premisesId: string, today: string): boolean {
  // The assignment itself, not rolesAtPremises: that pairs every role with every assigned premises, so a PIC at
  // one premises who is General Manager at another would count as PIC at both.
  return (
    staff.assignments.some((a) => a.role === 'Superintendent / PIC' && a.premisesId === premisesId) &&
    credentials.some((c) => c.userId === staff.userId && c.premisesId === premisesId && c.designation === 'Pharmacist' && credentialIsValid(c, today))
  )
}

export type AssortmentLevels = { minQty: number | null; reorderPoint: number | null; maxQty: number | null }
export type AssortmentProblem = 'assortment_level_not_whole' | 'assortment_levels_order'

/** Stock levels in base units: each whole and not negative; min ≤ reorder point < max, max above 0. */
export function assortmentProblems(l: AssortmentLevels): AssortmentProblem[] {
  const values = [l.minQty, l.reorderPoint, l.maxQty]
  if (values.some((v) => v !== null && (!Number.isSafeInteger(v) || v < 0))) return ['assortment_level_not_whole']
  const { minQty: min, reorderPoint: reorder, maxQty: max } = l
  const ordered =
    (max === null || max > 0) &&
    (min === null || reorder === null || min <= reorder) &&
    (reorder === null || max === null || reorder < max) &&
    (min === null || max === null || min <= max)
  return ordered ? [] : ['assortment_levels_order']
}

/**
 * The provisional tax code of a new product (ADR 0008, until the tax adviser confirms by 28 Feb 2027):
 * medicines and medical supplies D (exempt), other goods A (standard, 18%). Stored per product; the Owner
 * changes or confirms it product by product.
 */
export function defaultTaxCode(category: ProductCategory): TaxCode {
  return category === 'Medicine' || category === 'Medical supply' ? 'D' : 'A'
}

const isOwner = (s: StaffAccess) => s.assignments.some((a) => a.role === 'Owner')

/** A premises' assortment: the Owner, or a General Manager assigned to that premises. */
export function canManageAssortment(s: StaffAccess, premisesId: string): boolean {
  return canEditPremises(s, premisesId)
}

/** Prices: at a premises the Owner or its General Manager; the organization price list the Owner only. */
export function canManagePrices(s: StaffAccess, premisesId: string | null): boolean {
  return premisesId === null ? isOwner(s) : canEditPremises(s, premisesId)
}

/** Tax codes: the Owner only (ADR 0008). */
export function canSetTaxCode(s: StaffAccess): boolean {
  return isOwner(s)
}
