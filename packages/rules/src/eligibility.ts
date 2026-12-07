import type { Premises, ProductLifecycle, RuleVersion } from '@hola/domain'
import { isOnOrBefore, parseDay } from './dates.ts'

/**
 * Product eligibility at a premises (spec §6.2, §7.3, AC-05, AC-06).
 * Eligibility is checked BEFORE stock: a product outside the outlet's
 * permitted categories is "not permitted", never "out of stock" (Make Prompt 3).
 */
export type Eligibility =
  | { status: 'eligible'; ruleVersion: number }
  | { status: 'notActive'; reason: string }
  | { status: 'prescriptionRequired'; ruleVersion: number; reason: string }
  | { status: 'notPermittedAtOutlet'; reason: string }
  | { status: 'notClassified'; reason: string }
  | { status: 'blockedOffline'; reason: string }

/** The rule version in force at `at`, or undefined. Historic sales keep the version they used. */
export function activeRuleVersion(
  versions: ReadonlyArray<RuleVersion>,
  productId: string,
  at: Date,
): RuleVersion | undefined {
  return versions
    .filter(
      (v) =>
        v.productId === productId &&
        v.status === 'Approved' &&
        isOnOrBefore(v.effectiveFrom, at) &&
        (v.effectiveTo === null || (parseDay(v.effectiveTo) !== null && !isOnOrBefore(v.effectiveTo, at))),
    )
    .sort((a, b) => b.version - a.version)[0]
}

export function productEligibility(input: {
  productId: string
  /** The product's catalogue lifecycle: only Active products are sellable (spec §6.2, §6.5). */
  productLifecycle: ProductLifecycle
  premises: Pick<Premises, 'category'>
  ruleVersions: ReadonlyArray<RuleVersion>
  online: boolean
  at: Date
}): Eligibility {
  if (input.productLifecycle !== 'Active') {
    return { status: 'notActive', reason: `The product is ${input.productLifecycle} in the catalogue, not Active. Owner access is not an override.` }
  }
  const rule = activeRuleVersion(input.ruleVersions, input.productId, input.at)
  if (!rule) {
    return { status: 'notClassified', reason: 'No approved rule version is in force. Owner access is not an override.' }
  }
  if (!rule.permittedCategories.includes(input.premises.category)) {
    return { status: 'notPermittedAtOutlet', reason: `Not permitted at a ${input.premises.category}.` }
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
