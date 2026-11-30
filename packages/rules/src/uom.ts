import type { Pack } from '@hola/domain'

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

/** Validate a pack hierarchy: unique codes, positive whole factors, exactly one base unit (factor 1). */
export function validatePacks(packs: ReadonlyArray<Pack>): string[] {
  const problems: string[] = []
  const codes = new Set<string>()
  for (const p of packs) {
    if (codes.has(p.code)) problems.push(`Duplicate pack code ${p.code}`)
    codes.add(p.code)
    if (!Number.isSafeInteger(p.factor) || p.factor <= 0) problems.push(`Pack ${p.code} needs a positive whole factor`)
  }
  if (packs.filter((p) => p.factor === 1).length !== 1) problems.push('Exactly one pack must be the base unit (factor 1)')
  return problems
}
