import type { Pack } from '@hola/domain'
import { packProblems, type PackProblem } from './catalogue.ts'

/**
 * Unit-of-measure conversion (spec §6.4, AC-09). Stock is held in whole base
 * units (e.g. tablets); a pack (box, strip) converts by an explicit factor.
 */
export function baseUnits(packQuantity: number, pack: Pack): number {
  if (!Number.isSafeInteger(packQuantity) || packQuantity <= 0) {
    throw new RangeError('Pack quantity must be a positive whole number')
  }
  if (!Number.isSafeInteger(pack.factor) || pack.factor <= 0) {
    throw new RangeError(`Pack ${pack.code} has an invalid conversion factor`)
  }
  return packQuantity * pack.factor
}

const PACK_PROBLEM_WORDS: Record<PackProblem['code'], (pack: string) => string> = {
  pack_code_invalid: (p) => `Pack code ${p} must be 1–12 upper-case letters, digits or hyphens`,
  pack_code_duplicate: (p) => `Duplicate pack code ${p}`,
  pack_label_required: (p) => `Pack ${p} needs a label`,
  pack_factor_invalid: (p) => `Pack ${p} needs a positive whole factor`,
  pack_factor_duplicate: (p) => `Pack ${p} has the same size as another pack`,
  pack_base_missing: () => 'Exactly one pack must be the base unit (factor 1)',
  pack_not_whole_multiple: (p) => `Pack ${p} must hold a whole number of the next smaller pack`,
}

/** Validate a pack hierarchy (see packProblems), as English sentences. */
export function validatePacks(packs: ReadonlyArray<Pack>): string[] {
  return packProblems(packs).map((p) => PACK_PROBLEM_WORDS[p.code](p.pack ?? ''))
}
