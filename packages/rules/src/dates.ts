/** Date helpers that never depend on the machine's local time zone. */

/** Parse YYYY-MM-DD as the start of that UTC day; null for invalid input. */
export function parseDay(value: string | null | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const ms = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(ms) ? ms : null
}

/** A real calendar day in YYYY-MM-DD form (2026-02-30 is not). */
export function isCalendarDay(value: string | null | undefined): value is string {
  return parseDay(value) !== null && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
}

/** True when the day has fully started on or before `at` (i.e. the date is today or past). */
export function isOnOrBefore(day: string, at: Date): boolean {
  const ms = parseDay(day)
  return ms !== null && ms <= at.getTime()
}
