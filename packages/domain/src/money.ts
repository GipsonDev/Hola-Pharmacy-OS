/**
 * Money is always whole Tanzanian shillings held as a safe integer (spec §12.1).
 * Never use floating-point arithmetic for prices, totals, payments or costs.
 */
export type Tzs = number & { readonly __brand: 'TZS' }

export function tzs(value: number): Tzs {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`TZS amounts must be safe integers, got ${value}`)
  }
  return value as Tzs
}

export function addTzs(...amounts: Tzs[]): Tzs {
  return tzs(amounts.reduce((sum, a) => sum + a, 0))
}

/** Multiply a unit price by a whole quantity. */
export function lineTotal(unitPrice: Tzs, quantity: number): Tzs {
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    throw new RangeError('Quantity must be a non-negative whole number')
  }
  return tzs(unitPrice * quantity)
}

export function formatTzs(amount: Tzs, locale = 'en-TZ'): string {
  return `TZS ${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(amount)}`
}
