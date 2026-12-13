import { describe, expect, it } from 'vitest'
import type { RuleVersion } from '@hola/domain'
import { productEligibility } from './eligibility.ts'
import type { StaffAccess } from './identity.ts'
import {
  assortmentProblems,
  canCancelPrice,
  canManageAssortment,
  canManagePrices,
  canAuthorizeRangeMedicine,
  needsPharmacistAuthorization,
  rangeAuthorizationTarget,
  canSetTaxCode,
  defaultTaxCode,
  organizationPrice,
  priceEntryState,
  rangeWarning,
  priceProblems,
  resolvePrice,
  type PriceEntry,
} from './pricing.ts'

const TODAY = '2026-12-08'
const P1 = 'premises-1'
const P2 = 'premises-2'
const BOX = 'pack-box'
const TAB = 'pack-tab'

let n = 0
const entry = (over: Partial<PriceEntry> = {}): PriceEntry => ({
  id: `e${++n}`,
  premisesId: null,
  packId: BOX,
  priceTzs: 10_000,
  followsOrganization: false,
  effectiveFrom: '2026-12-01',
  status: 'Active',
  createdAt: `2026-12-01T08:00:${String(n).padStart(2, '0')}.000Z`,
  ...over,
})

describe('price resolution by date and premises (Step 2.3, V2.1 §3)', () => {
  it('uses the organization price when the premises has none', () => {
    const org = entry({ priceTzs: 12_000 })
    expect(resolvePrice([org], { packId: BOX, premisesId: P1, day: TODAY })).toEqual({ priceTzs: 12_000, entryId: org.id, source: 'organization', effectiveFrom: '2026-12-01' })
  })

  it('a premises price wins over the organization price, even an organization price that started later', () => {
    const local = entry({ premisesId: P1, priceTzs: 11_000, effectiveFrom: '2026-12-01' })
    const org = entry({ priceTzs: 12_500, effectiveFrom: '2026-12-05' })
    expect(resolvePrice([local, org], { packId: BOX, premisesId: P1, day: TODAY })?.priceTzs).toBe(11_000)
    // Another premises without its own price follows the organization.
    expect(resolvePrice([local, org], { packId: BOX, premisesId: P2, day: TODAY })?.priceTzs).toBe(12_500)
  })

  it('takes the entry with the latest start on or before the day; a future price waits for its day', () => {
    const old = entry({ priceTzs: 9_000, effectiveFrom: '2026-11-01' })
    const current = entry({ priceTzs: 10_000, effectiveFrom: '2026-12-01' })
    const future = entry({ priceTzs: 11_000, effectiveFrom: '2026-12-20' })
    const all = [future, old, current]
    expect(resolvePrice(all, { packId: BOX, premisesId: P1, day: TODAY })?.priceTzs).toBe(10_000)
    expect(resolvePrice(all, { packId: BOX, premisesId: P1, day: '2026-11-15' })?.priceTzs).toBe(9_000)
    expect(resolvePrice(all, { packId: BOX, premisesId: P1, day: '2026-12-20' })?.priceTzs).toBe(11_000)
    expect(resolvePrice(all, { packId: BOX, premisesId: P1, day: '2026-10-31' })).toBeNull()
  })

  it('a later entry for the same day corrects the price of that day', () => {
    const first = entry({ priceTzs: 10_000, effectiveFrom: TODAY, createdAt: '2026-12-08T07:00:00.000Z' })
    const fix = entry({ priceTzs: 1_000, effectiveFrom: TODAY, createdAt: '2026-12-08T07:05:00.000Z' })
    expect(resolvePrice([fix, first], { packId: BOX, premisesId: P1, day: TODAY })?.entryId).toBe(fix.id)
  })

  it('a cancelled entry never applies', () => {
    const current = entry({ priceTzs: 10_000 })
    const cancelled = entry({ priceTzs: 99_000, effectiveFrom: '2026-12-05', status: 'Cancelled' })
    expect(resolvePrice([current, cancelled], { packId: BOX, premisesId: P1, day: TODAY })?.priceTzs).toBe(10_000)
  })

  it('a premises can go back to the organization price', () => {
    const org = entry({ priceTzs: 12_000 })
    const local = entry({ premisesId: P1, priceTzs: 11_000, effectiveFrom: '2026-12-02' })
    const back = entry({ premisesId: P1, priceTzs: null, followsOrganization: true, effectiveFrom: '2026-12-06' })
    expect(resolvePrice([org, local, back], { packId: BOX, premisesId: P1, day: '2026-12-05' })?.priceTzs).toBe(11_000)
    expect(resolvePrice([org, local, back], { packId: BOX, premisesId: P1, day: TODAY })).toMatchObject({ priceTzs: 12_000, source: 'organization' })
  })

  it('each pack has its own price: a tablet is never priced from its box', () => {
    const box = entry({ packId: BOX, priceTzs: 10_000 })
    expect(resolvePrice([box], { packId: TAB, premisesId: P1, day: TODAY })).toBeNull()
  })
})

describe('price entries are whole TZS, from today on (Step 2.3)', () => {
  it('accepts a whole, positive price starting today or later', () => {
    expect(priceProblems({ priceTzs: 2_500, effectiveFrom: TODAY }, TODAY)).toEqual([])
    expect(priceProblems({ priceTzs: 1, effectiveFrom: '2027-01-01' }, TODAY)).toEqual([])
  })
  it('refuses fractional TZS, zero, negatives, unsafe and absurd amounts', () => {
    expect(priceProblems({ priceTzs: 2_500.5, effectiveFrom: TODAY }, TODAY)).toContain('price_not_whole')
    expect(priceProblems({ priceTzs: 0, effectiveFrom: TODAY }, TODAY)).toContain('price_not_positive')
    expect(priceProblems({ priceTzs: -100, effectiveFrom: TODAY }, TODAY)).toContain('price_not_positive')
    expect(priceProblems({ priceTzs: Number.MAX_SAFE_INTEGER + 2, effectiveFrom: TODAY }, TODAY)).toContain('price_not_whole')
    expect(priceProblems({ priceTzs: 1_000_000_001, effectiveFrom: TODAY }, TODAY)).toContain('price_too_high')
  })
  it('refuses a back-dated price: history is never rewritten', () => {
    expect(priceProblems({ priceTzs: 2_500, effectiveFrom: '2026-12-07' }, TODAY)).toEqual(['price_effective_from_past'])
  })
  it('only a price that has not started yet can be cancelled', () => {
    expect(canCancelPrice(entry({ effectiveFrom: '2026-12-09' }), TODAY)).toBe(true)
    expect(canCancelPrice(entry({ effectiveFrom: TODAY }), TODAY)).toBe(false)
    expect(canCancelPrice(entry({ effectiveFrom: '2026-12-09', status: 'Cancelled' }), TODAY)).toBe(false)
  })
})

describe('assortment stock levels (Step 2.3)', () => {
  it('accepts no levels, or whole levels with min ≤ reorder point < max', () => {
    expect(assortmentProblems({ minQty: null, reorderPoint: null, maxQty: null })).toEqual([])
    expect(assortmentProblems({ minQty: 10, reorderPoint: 20, maxQty: 100 })).toEqual([])
    expect(assortmentProblems({ minQty: 0, reorderPoint: null, maxQty: 50 })).toEqual([])
  })
  it('refuses fractions, negatives and levels out of order', () => {
    expect(assortmentProblems({ minQty: 1.5, reorderPoint: null, maxQty: null })).toEqual(['assortment_level_not_whole'])
    expect(assortmentProblems({ minQty: -1, reorderPoint: null, maxQty: null })).toEqual(['assortment_level_not_whole'])
    expect(assortmentProblems({ minQty: 30, reorderPoint: 20, maxQty: 100 })).toEqual(['assortment_levels_order'])
    expect(assortmentProblems({ minQty: null, reorderPoint: 100, maxQty: 100 })).toEqual(['assortment_levels_order'])
    expect(assortmentProblems({ minQty: null, reorderPoint: null, maxQty: 0 })).toEqual(['assortment_levels_order'])
  })
})

describe('a range that the rule version does not allow is flagged (compliance review of Step 2.3)', () => {
  const v = (over: Partial<RuleVersion> = {}): RuleVersion => ({
    productId: 'amox', version: 1, status: 'Approved', permittedCategories: ['Retail Pharmacy'], prescriptionRequired: false, effectiveFrom: '2026-12-01', effectiveTo: null, ...over,
  })
  const at = new Date('2026-12-08T09:00:00Z')
  it('warns when no version is in force, when it is suspended, or when it does not permit the premises type', () => {
    expect(rangeWarning([], 'amox', 'Retail Pharmacy', at)).toBe('range_no_rule_version')
    expect(rangeWarning([v({ status: 'Suspended' })], 'amox', 'Retail Pharmacy', at)).toBe('range_rule_suspended')
    expect(rangeWarning([v()], 'amox', 'ADDO', at)).toBe('range_not_permitted_here')
    expect(rangeWarning([v()], 'amox', 'Retail Pharmacy', at)).toBeNull()
  })
})

describe('provisional tax codes (ADR 0008)', () => {
  it('medicines and medical supplies are D (exempt); other goods A (18%)', () => {
    expect(defaultTaxCode('Medicine')).toBe('D')
    expect(defaultTaxCode('Medical supply')).toBe('D')
    expect(defaultTaxCode('Cosmetic')).toBe('A')
    expect(defaultTaxCode('Other')).toBe('A')
  })
})

describe('who manages assortment, prices and tax codes (decided 8 Dec 2026)', () => {
  const owner: StaffAccess = { userId: 'o', assignments: [{ role: 'Owner', premisesId: null }] }
  const gm: StaffAccess = { userId: 'g', assignments: [{ role: 'General Manager', premisesId: P1 }] }
  const pic: StaffAccess = { userId: 'p', assignments: [{ role: 'Superintendent / PIC', premisesId: P1 }] }
  const cashier: StaffAccess = { userId: 'c', assignments: [{ role: 'Cashier', premisesId: P1 }] }
  it('the Owner anywhere; a General Manager at their own premises only', () => {
    expect(canManageAssortment(owner, P2)).toBe(true)
    expect(canManageAssortment(gm, P1)).toBe(true)
    expect(canManageAssortment(gm, P2)).toBe(false)
    expect(canManageAssortment(pic, P1)).toBe(false)
    expect(canManageAssortment(cashier, P1)).toBe(false)
    expect(canManagePrices(gm, P1)).toBe(true)
    expect(canManagePrices(gm, P2)).toBe(false)
  })
  it('organization prices and tax codes are the Owner\'s only', () => {
    expect(canManagePrices(owner, null)).toBe(true)
    expect(canManagePrices(gm, null)).toBe(false)
    expect(canSetTaxCode(owner)).toBe(true)
    expect(canSetTaxCode(gm)).toBe(false)
  })
})

describe('AC-05: a product not in a premises\' assortment cannot be sold there (Step 2.3, spec §6.2)', () => {
  const rule: RuleVersion = {
    productId: 'amox',
    version: 1,
    status: 'Approved',
    permittedCategories: ['Retail Pharmacy'],
    prescriptionRequired: false,
    effectiveFrom: '2026-12-01',
    effectiveTo: null,
  }
  const base = { productId: 'amox', productLifecycle: 'Active' as const, premises: { category: 'Retail Pharmacy' as const }, ruleVersions: [rule], online: true, at: new Date('2026-12-08T09:00:00Z') }
  it('is refused when the premises does not stock it, even with an approved rule version', () => {
    expect(productEligibility({ ...base, inAssortment: false, rangeAuthorizedVersion: null }).status).toBe('notInAssortment')
    expect(productEligibility({ ...base, inAssortment: true, rangeAuthorizedVersion: null }).status).toBe('eligible')
  })
  it('an inactive product is reported as such first', () => {
    expect(productEligibility({ ...base, productLifecycle: 'Suspended', inAssortment: false, rangeAuthorizedVersion: null }).status).toBe('notActive')
  })
})

describe('price list display (Step 2.3 PR B)', () => {
  it('the organization price of a pack ignores every premises price', () => {
    const org = entry({ priceTzs: 12_000 })
    const local = entry({ premisesId: P1, priceTzs: 11_000, effectiveFrom: '2026-12-05' })
    const future = entry({ priceTzs: 13_000, effectiveFrom: '2026-12-20' })
    expect(organizationPrice([org, local, future], { packId: BOX, day: TODAY })).toEqual({ priceTzs: 12_000, entryId: org.id, source: 'organization', effectiveFrom: '2026-12-01' })
    expect(organizationPrice([local], { packId: BOX, day: TODAY })).toBeNull()
    expect(organizationPrice([org], { packId: TAB, day: TODAY })).toBeNull()
  })

  it('each entry is current, scheduled, replaced or cancelled, within its own premises (or the organization) and pack', () => {
    const old = entry({ priceTzs: 9_000, effectiveFrom: '2026-11-01' })
    const current = entry({ priceTzs: 10_000, effectiveFrom: '2026-12-01' })
    const future = entry({ priceTzs: 11_000, effectiveFrom: '2026-12-20' })
    const cancelled = entry({ priceTzs: 1, effectiveFrom: '2026-12-21', status: 'Cancelled' })
    const local = entry({ premisesId: P1, priceTzs: 8_000, effectiveFrom: '2026-11-15' })
    const back = entry({ premisesId: P1, priceTzs: null, followsOrganization: true, effectiveFrom: '2026-12-02' })
    const tab = entry({ packId: TAB, priceTzs: 100, effectiveFrom: '2026-10-01' })
    const all = [old, current, future, cancelled, local, back, tab]
    expect(all.map((e) => priceEntryState(all, e, TODAY))).toEqual(['replaced', 'current', 'scheduled', 'cancelled', 'replaced', 'current', 'current'])
  })
})

describe('AC-31: prescription and controlled medicines in a range need a pharmacist\'s authorization (V2.1 §17, provisional)', () => {
  const AT = new Date('2026-12-08T09:00:00Z')
  const v = (over: Partial<RuleVersion> = {}): RuleVersion => ({
    productId: 'amox',
    version: 1,
    status: 'Approved',
    permittedCategories: ['Retail Pharmacy'],
    prescriptionRequired: true,
    controlled: false,
    effectiveFrom: '2026-12-01',
    effectiveTo: null,
    ...over,
  })
  const sale = (versions: RuleVersion[], rangeAuthorizedVersion: number | null, online = true) =>
    productEligibility({ productId: 'amox', productLifecycle: 'Active', premises: { category: 'Retail Pharmacy' }, inAssortment: true, rangeAuthorizedVersion, ruleVersions: versions, online, at: AT })

  it('a prescription or controlled medicine needs it; an over-the-counter one does not', () => {
    expect(needsPharmacistAuthorization([v()], 'amox', AT)).toBe(true)
    expect(needsPharmacistAuthorization([v({ prescriptionRequired: false, controlled: true })], 'amox', AT)).toBe(true)
    expect(needsPharmacistAuthorization([v({ prescriptionRequired: false })], 'amox', AT)).toBe(false)
    expect(needsPharmacistAuthorization([], 'amox', AT)).toBe(false)
  })

  it('an approved version that starts later counts, so a pharmacist can authorize before it applies; drafts and ended versions do not', () => {
    const otcNow = v({ prescriptionRequired: false })
    expect(needsPharmacistAuthorization([otcNow, v({ version: 2, effectiveFrom: '2027-01-01' })], 'amox', AT)).toBe(true)
    expect(needsPharmacistAuthorization([otcNow, v({ version: 2, status: 'Draft' })], 'amox', AT)).toBe(false)
    expect(needsPharmacistAuthorization([otcNow, v({ version: 2, status: 'Pending review' })], 'amox', AT)).toBe(false)
    expect(needsPharmacistAuthorization([v({ effectiveFrom: '2026-11-01', effectiveTo: '2026-12-01' }), v({ version: 2, prescriptionRequired: false })], 'amox', AT)).toBe(false)
  })

  it('AC-05, AC-06, AC-31: the sale is refused until a pharmacist authorizes it in the range, whatever the cashier or the connection', () => {
    expect(sale([v()], null).status).toBe('notAuthorizedInRange')
    expect(sale([v()], null, false).status).toBe('notAuthorizedInRange')
    expect(sale([v({ prescriptionRequired: false, controlled: true })], null).status).toBe('notAuthorizedInRange')
    expect(sale([v()], 1).status).toBe('prescriptionRequired')
    expect(sale([v({ prescriptionRequired: false })], null).status).toBe('eligible')
  })

  it('AC-05, AC-31 (provisional): a new rule version in force needs a new authorization, whatever the old one allowed', () => {
    // Authorized while prescription-only (v1); v2 makes it controlled from 5 Dec.
    const versions = [v({ effectiveTo: '2026-12-04' }), v({ version: 2, effectiveFrom: '2026-12-05', controlled: true })]
    expect(sale(versions, 1).status).toBe('notAuthorizedInRange')
    expect(sale(versions, 2).status).toBe('controlledRequiresPharmacist')
    // A pharmacist who authorized early under a later version: it counts once that version is in force, not before.
    // effectiveTo is the first day a version no longer covers.
    const early = [v({ prescriptionRequired: false, effectiveTo: '2026-12-09' }), v({ version: 2, effectiveFrom: '2026-12-09' })]
    expect(sale(early, 2).status).toBe('eligible')
    expect(productEligibility({ productId: 'amox', productLifecycle: 'Active', premises: { category: 'Retail Pharmacy' }, inAssortment: true, rangeAuthorizedVersion: 2, ruleVersions: early, online: true, at: new Date('2026-12-09T09:00:00Z') }).status).toBe('prescriptionRequired')
  })

  it('AC-31: the version an authorization names is the restricted one in force, else the next approved restricted one', () => {
    expect(rangeAuthorizationTarget([v()], 'amox', AT)?.version).toBe(1)
    const otcNow = v({ prescriptionRequired: false, effectiveTo: '2026-12-31' })
    expect(rangeAuthorizationTarget([otcNow, v({ version: 2, effectiveFrom: '2027-01-01' }), v({ version: 3, effectiveFrom: '2027-02-01' })], 'amox', AT)?.version).toBe(2)
    expect(rangeAuthorizationTarget([otcNow], 'amox', AT)).toBeNull()
    expect(rangeAuthorizationTarget([v({ status: 'Suspended' })], 'amox', AT)).toBeNull()
  })

  it('AC-31: only a Superintendent / PIC at that premises with a valid Pharmacist credential authorizes; the Owner or a General Manager never does', () => {
    const today = '2026-12-08'
    const cred = (userId: string, premisesId = 'premises-1') => ({ userId, premisesId, designation: 'Pharmacist' as const, status: 'Verified' as const, expiry: '2027-12-31' })
    const pic: StaffAccess = { userId: 'ph1', assignments: [{ role: 'Superintendent / PIC', premisesId: 'premises-1' }] }
    const ownerPharmacist: StaffAccess = { userId: 'o1', assignments: [{ role: 'Owner', premisesId: null }] }
    const gmPharmacist: StaffAccess = { userId: 'gm1', assignments: [{ role: 'General Manager', premisesId: 'premises-1' }] }
    expect(canAuthorizeRangeMedicine(pic, [cred('ph1')], 'premises-1', today)).toBe(true)
    expect(canAuthorizeRangeMedicine(pic, [], 'premises-1', today)).toBe(false)
    expect(canAuthorizeRangeMedicine(pic, [{ ...cred('ph1'), expiry: today }], 'premises-1', today)).toBe(false)
    expect(canAuthorizeRangeMedicine(pic, [{ ...cred('ph1'), status: 'Suspended' as const }], 'premises-1', today)).toBe(false)
    expect(canAuthorizeRangeMedicine(pic, [cred('someone-else')], 'premises-1', today)).toBe(false)
    expect(canAuthorizeRangeMedicine(ownerPharmacist, [cred('o1')], 'premises-1', today)).toBe(false)
    expect(canAuthorizeRangeMedicine(gmPharmacist, [cred('gm1')], 'premises-1', today)).toBe(false)
  })

  it('AC-31 (provisional): the role and the credential must both be at that premises, as for restricted dispensing', () => {
    const today = '2026-12-08'
    const cred = { userId: 'ph2', premisesId: 'premises-2', designation: 'Pharmacist' as const, status: 'Verified' as const, expiry: '2027-12-31' }
    // A pharmacist in charge at premises 2 who is the General Manager at premises 1.
    const mixed: StaffAccess = {
      userId: 'ph2',
      assignments: [
        { role: 'Superintendent / PIC', premisesId: 'premises-2' },
        { role: 'General Manager', premisesId: 'premises-1' },
      ],
    }
    expect(canAuthorizeRangeMedicine(mixed, [cred], 'premises-2', today)).toBe(true)
    expect(canAuthorizeRangeMedicine(mixed, [cred], 'premises-1', today)).toBe(false)
    const both: StaffAccess = { userId: 'ph2', assignments: [...mixed.assignments, { role: 'Superintendent / PIC', premisesId: 'premises-1' }] }
    // In charge at premises 1 too, but the credential is recorded only at premises 2.
    expect(canAuthorizeRangeMedicine(both, [cred], 'premises-1', today)).toBe(false)
    expect(canAuthorizeRangeMedicine(both, [cred, { ...cred, premisesId: 'premises-1' }], 'premises-1', today)).toBe(true)
  })

  it('pinned until the superintendent pharmacist answers (backlog): an ADDO\'s PIC with an ADDO Dispenser credential cannot authorize', () => {
    const today = '2026-12-08'
    const addoPic: StaffAccess = { userId: 'ad1', assignments: [{ role: 'Superintendent / PIC', premisesId: 'addo-1' }] }
    const dispenser = { userId: 'ad1', premisesId: 'addo-1', designation: 'ADDO Dispenser' as const, status: 'Verified' as const, expiry: '2027-12-31' }
    expect(canAuthorizeRangeMedicine(addoPic, [dispenser], 'addo-1', today)).toBe(false)
  })
})
