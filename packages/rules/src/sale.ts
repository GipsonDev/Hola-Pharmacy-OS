import type { AppRole } from '@hola/domain'

/**
 * Discount and total validation (spec §5.2, §10.1). Ported from the prototype's saleAmounts().
 * All amounts are whole TZS.
 */
export type SaleAmounts = { subtotal: number; discount: number; total: number } | { error: string }

export function saleAmounts(input: {
  subtotal: number
  discount: number
  role: AppRole
  reason: string
  /** Maximum discount as a whole percentage of the subtotal */
  ceilingPercent: number
}): SaleAmounts {
  const { subtotal, discount, role, reason, ceilingPercent } = input
  if (![subtotal, discount].every((n) => Number.isSafeInteger(n) && n >= 0) || discount > subtotal) {
    return { error: 'Use non-negative whole TZS amounts. A discount cannot exceed the subtotal.' }
  }
  if (discount > 0 && (!['Owner', 'General Manager'].includes(role) || !reason.trim())) {
    return { error: 'Discounts need owner or manager permission and a reason.' }
  }
  if (discount > Math.floor((subtotal * ceilingPercent) / 100)) {
    return { error: `Discount exceeds the configured ${ceilingPercent}% limit.` }
  }
  return { subtotal, discount, total: subtotal - discount }
}
