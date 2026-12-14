import { describe, expect, it } from 'vitest'
import type { RuleVersion } from '@hola/domain'
import { saleLineIssues, type SaleLineFacts, type ReplayedSaleLine } from './sale-replay.ts'

/**
 * Sync replay re-checks each line of a sale made offline (Phase 2 Step 2.4 PR B, decided 14 Dec 2026). Facts the
 * server keeps with dates are judged at the time of the sale; facts kept only as they are now are judged at
 * replay. Any issue sends the sale to review (review_required), never rejected: it happened at the counter.
 */

const occurredAt = new Date('2026-12-10T09:00:00Z') // 12:00 in Dar es Salaam, 10 Dec
const replayedAt = new Date('2026-12-14T09:00:00Z')
const ctx = { premisesCategory: 'Retail Pharmacy' as const, occurredAt, replayedAt }

const version = (over: Partial<RuleVersion> = {}): RuleVersion => ({
  id: 'v1',
  productId: 'p1',
  version: 1,
  status: 'Approved',
  permittedCategories: ['Retail Pharmacy'],
  prescriptionRequired: false,
  controlled: false,
  effectiveFrom: '2026-12-01',
  effectiveTo: null,
  ...over,
})

const facts = (over: { product?: Partial<NonNullable<SaleLineFacts['product']>> | null; batch?: Partial<NonNullable<SaleLineFacts['batch']>> | null } = {}): SaleLineFacts => ({
  product:
    over.product === null
      ? undefined
      : {
          lifecycle: 'Active',
          inAssortment: true,
          rangeAuthorizedVersion: null,
          ruleVersions: [version()],
          packs: [
            { code: 'TAB', factor: 1, retiredOn: null },
            { code: 'STRIP', factor: 10, retiredOn: null },
          ],
          ...over.product,
        },
  batch: over.batch === null ? undefined : { productId: 'p1', status: 'Available', expiry: '2028-06-30', ...over.batch },
})

const line: ReplayedSaleLine = { productId: 'p1', batchId: 'b1', packCode: 'STRIP', packQuantity: 2, baseUnits: 20, ruleVersion: 1 }
const issues = (f: SaleLineFacts, l: Partial<ReplayedSaleLine> = {}) => saleLineIssues({ ...line, ...l }, f, ctx)

describe('saleLineIssues: a line that was and is in order has none', () => {
  it('an Active product, in the range, under the rule version in force at the sale, from an available unexpired batch', () => {
    expect(issues(facts())).toEqual([])
  })
})

describe('judged at the time of the sale (dated facts)', () => {
  it('AC-05: the line names the rule version that was in force when the sale happened', () => {
    expect(issues(facts(), { ruleVersion: 2 })).toEqual(['The sale recorded rule version 2, but version 1 was in force when it happened'])
    // A version approved after the sale does not change which version applied then.
    expect(issues(facts({ product: { ruleVersions: [version(), version({ id: 'v2', version: 2, effectiveFrom: '2026-12-12' })] } }))).toEqual([])
  })

  it('AC-05: no approved version in force at the time, or a premises type it did not permit', () => {
    expect(issues(facts({ product: { ruleVersions: [version({ effectiveFrom: '2026-12-11' })] } }))).toEqual(['No approved rule version was in force on the day of the sale'])
    expect(issues(facts({ product: { ruleVersions: [version({ permittedCategories: ['ADDO'] })] } }))).toEqual(['Rule version 1 did not permit a Retail Pharmacy on the day of the sale'])
  })

  it('spec §11.3 offline matrix (default deny, no approved offline policy): a prescription or controlled medicine sold offline goes to pharmacist review', () => {
    const offline = 'Prescription or controlled medicine sold with no approved offline policy: pharmacist review required'
    const rx = facts({ product: { ruleVersions: [version({ prescriptionRequired: true })], rangeAuthorizedVersion: 1 } })
    expect(issues(rx)).toEqual([offline])
    const controlled = facts({ product: { ruleVersions: [version({ controlled: true })], rangeAuthorizedVersion: 1 } })
    expect(issues(controlled)).toEqual([offline])
  })

  it('AC-07: a batch already expired when it was sold', () => {
    expect(issues(facts({ batch: { expiry: '2026-12-10' } }))).toEqual(['The batch had expired when it was sold (expiry 2026-12-10)'])
    // Expiring after the sale is not an issue with the sale.
    expect(issues(facts({ batch: { expiry: '2026-12-12' } }))).toEqual([])
    // Expired from the start of the expiry day in Dar es Salaam: 01:00 there is still 9 Dec in UTC.
    const early = saleLineIssues(line, facts({ batch: { expiry: '2026-12-10' } }), { ...ctx, occurredAt: new Date('2026-12-09T22:00:00Z') })
    expect(early).toEqual(['The batch had expired when it was sold (expiry 2026-12-10)'])
  })
})

describe('judged at replay (facts kept only as they are now)', () => {
  it('a product suspended or withdrawn while the counter was offline', () => {
    expect(issues(facts({ product: { lifecycle: 'Suspended' } }))).toEqual(['The product is Suspended in the catalogue now'])
    expect(issues(facts({ product: { lifecycle: 'Withdrawn' } }))).toEqual(['The product is Withdrawn in the catalogue now'])
  })

  it('the rule version used is suspended now, said as such (never as if the counter sold under a suspension)', () => {
    expect(issues(facts({ product: { ruleVersions: [version({ status: 'Suspended' })] } }))).toEqual(['Rule version 1 is suspended now'])
  })

  it('a product no longer in this premises\' range', () => {
    expect(issues(facts({ product: { inAssortment: false } }))).toEqual(['This premises does not stock the product now'])
  })

  it('AC-31: a prescription or controlled medicine not authorized in the range under the version used', () => {
    const rx = facts({ product: { ruleVersions: [version({ prescriptionRequired: true })], rangeAuthorizedVersion: null } })
    expect(issues(rx)).toContain("The product is not authorized in this premises' range now (rule version 1 needs it)")
    // Re-authorized under a later version since: said so, to help the reviewer.
    const later = facts({ product: { ruleVersions: [version({ prescriptionRequired: true })], rangeAuthorizedVersion: 2 } })
    expect(issues(later)).toContain("The product is authorized in this premises' range under rule version 2 now, not under version 1 used by the sale")
  })

  it('AC-07: a batch recalled, quarantined or otherwise blocked since', () => {
    expect(issues(facts({ batch: { status: 'Recalled' } }))).toEqual(['The batch is Recalled now'])
    expect(issues(facts({ batch: { status: 'Quarantined' } }))).toEqual(['The batch is Quarantined now'])
  })
})

describe('what the line names must belong together', () => {
  it('an unknown product or batch, or a batch of another product, goes to review (never rejected)', () => {
    expect(issues(facts({ product: null }))).toEqual(['The product is not in this organization\'s catalogue'])
    expect(issues(facts({ batch: null }))).toEqual(['The batch is not known in this organization'])
    expect(issues(facts({ batch: { productId: 'p2' } }))).toEqual(['The batch is of another product'])
  })

  it('AC-09: the pack exists for the product and base units equal pack quantity × factor', () => {
    expect(issues(facts(), { packCode: 'BOX' })).toEqual(['Pack BOX is not a pack of this product'])
    expect(issues(facts(), { baseUnits: 2 })).toEqual(['2 × STRIP is 20 base units, but the line says 2'])
    // A pack retired after the sale still counts; one retired before it does not.
    expect(issues(facts({ product: { packs: [{ code: 'STRIP', factor: 10, retiredOn: '2026-12-12' }] } }))).toEqual([])
    expect(issues(facts({ product: { packs: [{ code: 'STRIP', factor: 10, retiredOn: '2026-12-05' }] } }))).toEqual(['Pack STRIP is not a pack of this product'])
  })

  it('a demo product (never Active, no approved version) always goes to review', () => {
    const demo = facts({ product: { lifecycle: 'Draft', ruleVersions: [version({ status: 'Draft' })] } })
    expect(issues(demo)).toEqual(['The product is Draft in the catalogue now', 'No approved rule version was in force on the day of the sale'])
  })

  it('reports every issue of the line, not only the first', () => {
    expect(issues(facts({ product: { lifecycle: 'Suspended', inAssortment: false }, batch: { status: 'Recalled' } }))).toEqual([
      'The product is Suspended in the catalogue now',
      'This premises does not stock the product now',
      'The batch is Recalled now',
    ])
  })
})
