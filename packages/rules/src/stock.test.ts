import { describe, expect, it } from 'vitest'
import { EXPIRY_WARNING_DAYS, expiryState, expiryReminders } from './index.ts'

describe('near expiry (Step 2.5 PR C1, decided 15 Dec 2026)', () => {
  it('is 90 days, the same horizon as the licence and credential reminders', () => {
    expect(EXPIRY_WARNING_DAYS).toBe(90)
    const premises = { id: 'p1', licenceStatus: 'Verified' as const, licenceExpiry: '2027-03-15' }
    // 90 days after 15 Dec 2026 is 15 Mar 2027: reminded at the horizon's edge, as a batch is near expiry.
    expect(expiryReminders(premises, [], '2026-12-15')).toHaveLength(1)
    expect(expiryState('2027-03-15', '2026-12-15')).toBe('near')
  })
  it('expired on or before today; near within 90 days; otherwise fine', () => {
    expect(expiryState('2026-12-15', '2026-12-15')).toBe('expired')
    expect(expiryState('2026-01-01', '2026-12-15')).toBe('expired')
    expect(expiryState('2026-12-16', '2026-12-15')).toBe('near')
    expect(expiryState('2027-03-16', '2026-12-15')).toBe('ok')
    expect(expiryState('not a day', '2026-12-15')).toBe('expired') // an unreadable expiry is never sold (as stockBuckets)
  })
})
