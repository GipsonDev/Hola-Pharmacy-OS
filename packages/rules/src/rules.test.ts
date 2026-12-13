import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import type { BatchBalance, Premises, ProfessionalCredential, RuleVersion } from '@hola/domain'
import {
  premisesActivationIssues,
  sellingBlockers,
  canUsePremises,
  canApprove,
  stockBuckets,
  fefoOrder,
  baseUnits,
  validatePacks,
  productEligibility,
  activeRuleVersion,
  saleAmounts,
  type PicFacts,
} from './index.ts'

const AT = new Date('2026-11-30T09:00:00Z')

const ready: Premises = {
  id: 'mlg',
  organizationId: 'org',
  name: 'Malangali',
  code: 'MLG',
  category: 'Retail Pharmacy',
  status: 'Active',
  licenceStatus: 'Verified',
  licenceExpiry: '2027-11-30',
  picAssignment: 'Fictional PIC',
  picUserId: 'pic',
  sellingEnabled: true,
}
const credential: ProfessionalCredential = { userId: 'pic', premisesId: 'mlg', designation: 'Pharmacist', status: 'Verified', expiry: '2027-11-30' }
/** The named PIC, in post: Active, holding the PIC role at the premises. */
const PIC: PicFacts = {
  inOrganization: true,
  statusAtOccurredAt: 'Active',
  assignments: [{ role: 'Superintendent / PIC', premisesId: 'mlg', effectiveFrom: '2026-01-01', effectiveTo: null }],
}

describe('premises activation gate (AC-03, AC-04)', () => {
  it('allows a fully ready premises', () => {
    expect(premisesActivationIssues(ready, [credential], PIC, AT)).toEqual([])
  })
  it('blocks pending verification even with PIC, credential and selling enabled', () => {
    expect(premisesActivationIssues({ ...ready, licenceStatus: 'Pending verification' }, [credential], PIC, AT).join()).toMatch(
      /licence evidence/,
    )
  })
  it('blocks an expired licence, a blank PIC and selling switched off', () => {
    const issues = premisesActivationIssues(
      { ...ready, licenceExpiry: '2026-01-01', picUserId: null, sellingEnabled: false },
      [credential],
      PIC,
      AT,
    ).join(';')
    expect(issues).toMatch(/licence/)
    expect(issues).toMatch(/pharmacist-in-charge/)
    expect(issues).toMatch(/selling/)
  })
  it('rejects credentials that are pending, expired, for another premises or missing', () => {
    for (const creds of [
      [],
      [{ ...credential, premisesId: 'mby' }],
      [{ ...credential, status: 'Pending verification' as const }],
      [{ ...credential, expiry: '2026-01-01' }],
      [{ ...credential, expiry: 'not-a-date' }],
    ]) {
      expect(premisesActivationIssues(ready, creds, PIC, AT).join()).toMatch(/credential/)
    }
  })
  it('a credential or licence stops counting at the start of its expiry day in Dar es Salaam (UTC+3), not at UTC midnight', () => {
    const evening = new Date('2026-11-29T20:59:00Z') // 23:59 on 29 Nov in Dar es Salaam
    const night = new Date('2026-11-29T22:00:00Z') // 01:00 on 30 Nov in Dar es Salaam, still 29 Nov in UTC
    expect(premisesActivationIssues(ready, [{ ...credential, expiry: '2026-11-30' }], PIC, evening)).toEqual([])
    expect(premisesActivationIssues(ready, [{ ...credential, expiry: '2026-11-30' }], PIC, night).join()).toMatch(/credential/)
    expect(premisesActivationIssues({ ...ready, licenceExpiry: '2026-11-30' }, [credential], PIC, evening)).toEqual([])
    expect(premisesActivationIssues({ ...ready, licenceExpiry: '2026-11-30' }, [credential], PIC, night).join()).toMatch(/licence/)
  })
  it('impossible expiry dates never count', () => {
    expect(premisesActivationIssues(ready, [{ ...credential, expiry: '2027-02-30' }], PIC, AT).join()).toMatch(/credential/)
    expect(premisesActivationIssues({ ...ready, licenceExpiry: '2027-02-30' }, [credential], PIC, AT).join()).toMatch(/licence/)
  })
  it('AC-03: only the named PIC\'s own credential counts, of the designation the category requires (Step 1.6)', () => {
    // Someone else's credential at the premises does not satisfy the gate.
    expect(premisesActivationIssues(ready, [{ ...credential, userId: 'cashier' }], PIC, AT).join()).toMatch(/credential/)
    // Retail and wholesale need a Pharmacist.
    expect(premisesActivationIssues(ready, [{ ...credential, designation: 'Pharmaceutical Technologist' }], PIC, AT).join()).toMatch(/credential/)
    expect(premisesActivationIssues({ ...ready, category: 'Wholesale Pharmacy' }, [{ ...credential, designation: 'ADDO Dispenser' }], PIC, AT).join()).toMatch(/credential/)
    // An ADDO: an ADDO Dispenser or higher.
    for (const designation of ['ADDO Dispenser', 'Pharmaceutical Assistant', 'Pharmaceutical Technologist', 'Pharmacist'] as const)
      expect(premisesActivationIssues({ ...ready, category: 'ADDO' }, [{ ...credential, designation }], PIC, AT)).toEqual([])
  })
  it('AC-03: selling may be switched on only when every other item is ready and the premises is active', () => {
    expect(sellingBlockers({ ...ready, sellingEnabled: false }, [credential], PIC, AT)).toEqual([])
    expect(sellingBlockers({ ...ready, sellingEnabled: false, licenceStatus: 'Pending verification' }, [credential], PIC, AT)).toEqual(['licence_not_verified'])
    expect(sellingBlockers({ ...ready, sellingEnabled: false, licenceExpiry: '2026-11-30' }, [credential], PIC, AT)).toEqual(['licence_expired'])
    expect(sellingBlockers({ ...ready, sellingEnabled: false, picUserId: null }, [credential], PIC, AT)).toEqual(['pic_not_named', 'pic_credential_missing'])
    expect(sellingBlockers({ ...ready, sellingEnabled: false, status: 'Inactive' }, [], PIC, AT)).toEqual(['premises_inactive', 'pic_credential_missing'])
  })
  it('AC-03: the named PIC must still be in post: an ended or future role, another premises, suspension or no account stop sales (review of Step 1.6)', () => {
    const role = PIC.assignments[0]!
    const notInPost: PicFacts[] = [
      { ...PIC, assignments: [{ ...role, effectiveTo: '2026-11-29' }] }, // ended yesterday
      { ...PIC, assignments: [{ ...role, effectiveFrom: '2026-12-01' }] }, // not started
      { ...PIC, assignments: [{ ...role, premisesId: 'mby' }] }, // PIC elsewhere
      { ...PIC, assignments: [{ ...role, role: 'Cashier' }] }, // another role here
      { ...PIC, statusAtOccurredAt: 'Suspended' },
      { ...PIC, statusAtOccurredAt: null },
      { ...PIC, inOrganization: false },
    ]
    for (const pic of notInPost) {
      expect(premisesActivationIssues(ready, [credential], pic, AT).join()).toMatch(/pharmacist-in-charge/)
      expect(sellingBlockers({ ...ready, sellingEnabled: false }, [credential], pic, AT)).toEqual(['pic_not_in_post'])
    }
    expect(sellingBlockers({ ...ready, sellingEnabled: false }, [credential], null, AT)).toEqual(['pic_not_in_post'])
    // A role ending today still applies today (the day being traded keeps its roles).
    expect(premisesActivationIssues(ready, [credential], { ...PIC, assignments: [{ ...role, effectiveTo: '2026-11-30' }] }, AT)).toEqual([])
  })
  it('blocks when no premises is selected', () => {
    expect(premisesActivationIssues(undefined, [credential], PIC, AT)).toHaveLength(1)
  })
})

describe('premises access (AC-02)', () => {
  it('locks staff roles to assigned premises and fails closed', () => {
    expect(canUsePremises('Cashier', ['mlg'], 'mlg')).toBe(true)
    expect(canUsePremises('Cashier', ['mlg'], 'mby')).toBe(false)
    expect(canUsePremises('PharmTech', [], 'mlg')).toBe(false)
    expect(canUsePremises('General Manager', ['mlg'], 'mby')).toBe(false)
    expect(canUsePremises('Owner', [], 'mby')).toBe(true)
    expect(canUsePremises('System Administrator', ['mlg'], 'mlg')).toBe(false)
  })
  it('only a pharmacist approves controlled dispensing and rule changes', () => {
    expect(canApprove('Superintendent / PIC', 'controlled.dispense')).toBe(true)
    expect(canApprove('Owner', 'controlled.dispense')).toBe(false)
    expect(canApprove('Owner', 'rule.change')).toBe(false)
  })
})

describe('stock buckets (AC-07)', () => {
  const batch: BatchBalance = { physical: 100, reserved: 20, status: 'Available', expiry: '2028-01-01' }
  it('splits sellable stock', () => {
    expect(stockBuckets(batch, AT, 5)).toEqual({ physical: 100, available: 75, reserved: 25, quarantined: 0, expired: 0 })
  })
  it('puts expired stock in its own bucket', () => {
    expect(stockBuckets({ ...batch, physical: 24, reserved: 0, expiry: '2026-10-31' }, AT)).toEqual({
      physical: 24,
      available: 0,
      reserved: 0,
      quarantined: 0,
      expired: 24,
    })
  })
  it('always adds up to physical', () => {
    const status = fc.constantFrom('Available', 'Quarantined', 'Recalled', 'Damaged', 'Suspended' as const)
    const expiry = fc.constantFrom('2025-01-01', '2026-11-30', '2026-12-01', '2030-06-30', 'bad')
    fc.assert(
      fc.property(fc.nat(100_000), fc.nat(100_000), fc.nat(1_000), status, expiry, (physical, reserved, pending, s, e) => {
        const b = stockBuckets({ physical, reserved, status: s, expiry: e }, AT, pending)
        expect(b.available + b.reserved + b.quarantined + b.expired).toBe(b.physical)
        expect(Object.values(b).every((n) => n >= 0)).toBe(true)
      }),
    )
  })
  it('FEFO picks the earliest valid expiry and skips blocked batches', () => {
    const order = fefoOrder(
      [
        { id: 'late', physical: 10, reserved: 0, status: 'Available', expiry: '2028-01-01' },
        { id: 'early', physical: 10, reserved: 0, status: 'Available', expiry: '2027-01-01' },
        { id: 'expired', physical: 10, reserved: 0, status: 'Available', expiry: '2026-01-01' },
        { id: 'recalled', physical: 10, reserved: 0, status: 'Recalled', expiry: '2026-12-31' },
      ],
      AT,
    )
    expect(order.map((b) => b.id)).toEqual(['early', 'late'])
  })
})

describe('unit of measure (AC-09)', () => {
  const packs = [
    { code: 'BOX', label: 'Box (10 strips)', factor: 100 },
    { code: 'STRIP', label: 'Strip (10 tablets)', factor: 10 },
    { code: 'TAB', label: 'Tablet', factor: 1 },
  ]
  it('converts packs to base units', () => {
    expect(baseUnits(1, packs[0]!)).toBe(100)
    expect(baseUnits(3, packs[1]!)).toBe(30)
    expect(() => baseUnits(0.5, packs[1]!)).toThrow(RangeError)
  })
  it('validates a pack hierarchy', () => {
    expect(validatePacks(packs)).toEqual([])
    expect(validatePacks([{ code: 'BOX', label: 'Box', factor: 100 }])).toHaveLength(1)
  })
})

describe('product eligibility (AC-05, AC-06)', () => {
  const rule = (over: Partial<RuleVersion> = {}): RuleVersion => ({
    productId: 'amox',
    version: 1,
    status: 'Approved',
    permittedCategories: ['Retail Pharmacy', 'Wholesale Pharmacy'],
    prescriptionRequired: true,
    effectiveFrom: '2026-11-01',
    effectiveTo: null,
    ...over,
  })
  it('an ADDO cannot sell a product outside its ruleset, whatever the stock', () => {
    expect(
      productEligibility({ inAssortment: true, rangeAuthorizedVersion: 1, productId: 'amox', productLifecycle: 'Active', premises: { category: 'ADDO' }, ruleVersions: [rule()], online: true, at: AT })
        .status,
    ).toBe('notPermittedAtOutlet')
  })
  it('unclassified products are not saleable', () => {
    expect(
      productEligibility({ inAssortment: true, rangeAuthorizedVersion: 1,
        productId: 'amox',
        productLifecycle: 'Active',
        premises: { category: 'Retail Pharmacy' },
        ruleVersions: [rule({ status: 'Pending review' })],
        online: true,
        at: AT,
      }).status,
    ).toBe('notClassified')
  })
  it('prescription medicines need review online and are blocked offline', () => {
    const base = { productId: 'amox', productLifecycle: 'Active' as const, premises: { category: 'Retail Pharmacy' as const }, ruleVersions: [rule()], at: AT }
    expect(productEligibility({ inAssortment: true, rangeAuthorizedVersion: 1, ...base, online: true }).status).toBe('prescriptionRequired')
    expect(productEligibility({ inAssortment: true, rangeAuthorizedVersion: 1, ...base, online: false }).status).toBe('blockedOffline')
  })
  it('only an Active product is sellable, whatever its rule version (spec §6.5)', () => {
    for (const productLifecycle of ['Draft', 'Reviewed', 'Approved', 'Suspended', 'Withdrawn'] as const) {
      expect(
        productEligibility({ inAssortment: true, rangeAuthorizedVersion: 1, productId: 'amox', productLifecycle, premises: { category: 'Retail Pharmacy' }, ruleVersions: [rule({ prescriptionRequired: false })], online: true, at: AT }).status,
      ).toBe('notActive')
    }
  })
  it('uses the latest approved version in force on the date', () => {
    const versions = [rule({ version: 1 }), rule({ version: 2, effectiveFrom: '2027-01-01' })]
    expect(activeRuleVersion(versions, 'amox', AT)?.version).toBe(1)
    expect(activeRuleVersion(versions, 'amox', new Date('2027-02-01T00:00:00Z'))?.version).toBe(2)
  })
})

describe('sale amounts', () => {
  it('enforces discount permission, reason and ceiling', () => {
    expect(saleAmounts({ subtotal: 10000, discount: 500, role: 'Cashier', reason: 'x', ceilingPercent: 10 })).toHaveProperty(
      'error',
    )
    expect(saleAmounts({ subtotal: 10000, discount: 1001, role: 'Owner', reason: 'ok', ceilingPercent: 10 })).toHaveProperty(
      'error',
    )
    expect(saleAmounts({ subtotal: 10000, discount: 1000, role: 'Owner', reason: 'ok', ceilingPercent: 10 })).toEqual({
      subtotal: 10000,
      discount: 1000,
      total: 9000,
    })
  })
})
