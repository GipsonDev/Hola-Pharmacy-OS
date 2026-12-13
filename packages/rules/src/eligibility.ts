import type { Premises, ProductLifecycle, RuleVersion } from '@hola/domain'
import { isCalendarDay } from './dates.ts'
import { businessDay } from './sync-actor.ts'

/**
 * Product eligibility at a premises (spec §6.2, §7.3, AC-05, AC-06).
 * Eligibility is checked BEFORE stock: a product outside the outlet's
 * permitted categories is "not permitted", never "out of stock" (Make Prompt 3).
 */
export type Eligibility =
  | { status: 'eligible'; ruleVersion: number }
  | { status: 'notActive'; reason: string }
  | { status: 'notInAssortment'; reason: string }
  | { status: 'notAuthorizedInRange'; ruleVersion: number; reason: string }
  | { status: 'prescriptionRequired'; ruleVersion: number; reason: string }
  | { status: 'notPermittedAtOutlet'; ruleVersion: number; reason: string }
  | { status: 'notClassified'; reason: string }
  | { status: 'ruleSuspended'; ruleVersion: number; reason: string }
  | { status: 'controlledRequiresPharmacist'; ruleVersion: number; reason: string }
  | { status: 'blockedOffline'; reason: string }

/**
 * The rule version in force on the business day of `at` (Africa/Dar_es_Salaam): the highest version,
 * approved or suspended, whose dates cover that day (`effectiveTo` is the first day it no longer applies).
 * A suspended one is returned as it is: it blocks the sale. Once a suspended version has taken effect, no
 * lower version applies again, not even after the suspended one's end date: only a higher approved version
 * lifts the block (decided 8 Dec 2026; compliance review of Step 2.2). Drafts and versions under review
 * never apply.
 */
export function ruleVersionInForce(versions: ReadonlyArray<RuleVersion>, productId: string, at: Date): RuleVersion | undefined {
  const day = businessDay(at)
  const started = versions.filter(
    (v) => v.productId === productId && (v.status === 'Approved' || v.status === 'Suspended') && isCalendarDay(v.effectiveFrom) && v.effectiveFrom <= day,
  )
  const latestSuspended = started.filter((v) => v.status === 'Suspended').sort((a, b) => b.version - a.version)[0]
  const covering = started
    .filter((v) => (v.effectiveTo === null || (isCalendarDay(v.effectiveTo) && v.effectiveTo > day)) && (!latestSuspended || v.version >= latestSuspended.version))
    .sort((a, b) => b.version - a.version)[0]
  return covering ?? latestSuspended
}

/** The approved rule version a sale on `at` uses, or undefined. Historic sales keep the version they used. */
export function activeRuleVersion(versions: ReadonlyArray<RuleVersion>, productId: string, at: Date): RuleVersion | undefined {
  const v = ruleVersionInForce(versions, productId, at)
  return v?.status === 'Approved' ? v : undefined
}

export function productEligibility(input: {
  productId: string
  /** The product's catalogue lifecycle: only Active products are sellable (spec §6.2, §6.5). */
  productLifecycle: ProductLifecycle
  premises: Pick<Premises, 'category'>
  /** The premises stocks the product: an active assortment row (spec §6.2, Step 2.3). */
  inAssortment: boolean
  /**
   * The rule version number under which the pharmacist in charge authorized the product in this premises' range,
   * or null (V2.1 §17, AC-31). It counts only while that version is the one in force (provisional, 13 Dec 2026).
   */
  rangeAuthorizedVersion: number | null
  ruleVersions: ReadonlyArray<RuleVersion>
  online: boolean
  at: Date
}): Eligibility {
  if (input.productLifecycle !== 'Active') {
    return { status: 'notActive', reason: `The product is ${input.productLifecycle} in the catalogue, not Active. Owner access is not an override.` }
  }
  if (!input.inAssortment) {
    return { status: 'notInAssortment', reason: 'This premises does not stock the product: add it to the premises assortment first.' }
  }
  const rule = ruleVersionInForce(input.ruleVersions, input.productId, input.at)
  if (rule?.status === 'Suspended') {
    return { status: 'ruleSuspended', ruleVersion: rule.version, reason: 'The rule version in force is suspended. A pharmacist must approve a new one. Owner access is not an override.' }
  }
  if (!rule) {
    return { status: 'notClassified', reason: 'No approved rule version is in force. Owner access is not an override.' }
  }
  if (!rule.permittedCategories.includes(input.premises.category)) {
    return { status: 'notPermittedAtOutlet', ruleVersion: rule.version, reason: `Not permitted at a ${input.premises.category}.` }
  }
  // A prescription or controlled medicine is sold at a premises only once the pharmacist in charge there has
  // authorized it in that premises' range under the rule version now in force, whoever added it (V2.1 §17, AC-31).
  // Checked here, at the sale, so a product reclassified after it was authorized waits for a new authorization.
  if ((rule.prescriptionRequired || rule.controlled) && input.rangeAuthorizedVersion !== rule.version) {
    return {
      status: 'notAuthorizedInRange',
      ruleVersion: rule.version,
      reason: `A prescription or controlled medicine: the pharmacist in charge at this premises (Superintendent / PIC with a valid Pharmacist credential) must authorize it in this premises' range under rule version ${rule.version} first. Owner access is not an override.`,
    }
  }
  // A controlled medicine always needs a pharmacist, whatever the prescription flag (spec §3.2, §7.3).
  if (rule.controlled) {
    if (!input.online) {
      return { status: 'blockedOffline', reason: 'Controlled medicines are blocked offline.' }
    }
    return {
      status: 'controlledRequiresPharmacist',
      ruleVersion: rule.version,
      reason: 'Controlled medicine: a pharmacist with a valid credential at this premises must authorize it. Owner access is not an override.',
    }
  }
  if (rule.prescriptionRequired) {
    if (!input.online) {
      return { status: 'blockedOffline', reason: 'Prescription medicines are blocked offline unless an approved offline policy exists.' }
    }
    return {
      status: 'prescriptionRequired',
      ruleVersion: rule.version,
      reason: 'Prescription and verified professional review required. Cashier access grants no dispensing authority.',
    }
  }
  return { status: 'eligible', ruleVersion: rule.version }
}
