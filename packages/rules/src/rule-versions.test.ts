import type { RuleVersion } from '@hola/domain'
import { describe, expect, it } from 'vitest'
import { activeRuleVersion, overriddenScheduledVersion, productEligibility, ruleVersionInForce, ruleVersionMoves, ruleVersionProblems, type CatalogueActor } from './index.ts'

const OWNER: CatalogueActor = { edit: true, approver: false, owner: true }
const PHARMACIST: CatalogueActor = { edit: true, approver: true, owner: false }
const READER: CatalogueActor = { edit: false, approver: false, owner: false }
const TODAY = '2026-12-08'

const rule = (over: Partial<RuleVersion> = {}): RuleVersion => ({
  id: 'r1',
  productId: 'amox',
  version: 1,
  status: 'Approved',
  permittedCategories: ['Retail Pharmacy', 'Wholesale Pharmacy'],
  prescriptionRequired: false,
  controlled: false,
  effectiveFrom: '2026-11-01',
  effectiveTo: null,
  ...over,
})
const at = (day: string) => new Date(`${day}T09:00:00+03:00`)
const eligibility = (ruleVersions: RuleVersion[], category: 'Retail Pharmacy' | 'ADDO' = 'Retail Pharmacy', day = TODAY, online = true) =>
  productEligibility({ inAssortment: true, rangeAuthorizedVersion: ruleVersionInForce(ruleVersions, 'amox', at(day))?.version ?? null, productId: 'amox', productLifecycle: 'Active', premises: { category }, ruleVersions, online, at: at(day) })

describe('AC-05: the rule version in force decides, by date and premises', () => {
  it('the latest version whose dates cover the day applies; a later one only from its first day', () => {
    const versions = [rule({ id: 'r1' }), rule({ id: 'r2', version: 2, effectiveFrom: '2027-01-01', permittedCategories: ['Retail Pharmacy', 'ADDO'] })]
    expect(activeRuleVersion(versions, 'amox', at('2026-12-31'))?.id).toBe('r1')
    expect(activeRuleVersion(versions, 'amox', at('2027-01-01'))?.id).toBe('r2')
    expect(eligibility(versions, 'ADDO', '2026-12-31').status).toBe('notPermittedAtOutlet')
    expect(eligibility(versions, 'ADDO', '2027-01-01')).toEqual({ status: 'eligible', ruleVersion: 2 })
  })

  it('a historic sale keeps the version in force when it was made, whatever came later', () => {
    const before = [rule()]
    const sold = eligibility(before, 'Retail Pharmacy', '2026-12-10')
    const after = [rule({ status: 'Suspended' }), rule({ id: 'r2', version: 2, effectiveFrom: '2026-12-20', prescriptionRequired: true })]
    expect(sold).toEqual({ status: 'eligible', ruleVersion: 1 })
    // The sale recorded version 1; asking again for its day after the changes gives the record, not a rewrite.
    expect(ruleVersionInForce(after, 'amox', at('2026-12-10'))?.version).toBe(1)
  })

  it('an end date is the first day the version no longer applies', () => {
    const versions = [rule({ effectiveTo: '2026-12-31' })]
    expect(activeRuleVersion(versions, 'amox', at('2026-12-30'))?.id).toBe('r1')
    expect(activeRuleVersion(versions, 'amox', at('2026-12-31'))).toBeUndefined()
  })

  it('drafts and versions under review never apply', () => {
    expect(eligibility([rule({ status: 'Draft' })]).status).toBe('notClassified')
    expect(eligibility([rule({ status: 'Pending review' })]).status).toBe('notClassified')
  })
})

describe('AC-06: an ADDO cannot sell outside its ruleset, even with stock', () => {
  it('a product not permitted at an ADDO is refused there and allowed at a retail pharmacy', () => {
    expect(eligibility([rule()], 'ADDO')).toMatchObject({ status: 'notPermittedAtOutlet', ruleVersion: 1 })
    expect(eligibility([rule()], 'Retail Pharmacy')).toEqual({ status: 'eligible', ruleVersion: 1 })
  })
})

describe('suspension (decided 8 Dec 2026)', () => {
  it('a suspended version in force blocks the sale; an older approved version never comes back by itself', () => {
    const versions = [rule({ id: 'r1' }), rule({ id: 'r2', version: 2, effectiveFrom: '2026-12-01', status: 'Suspended' })]
    expect(ruleVersionInForce(versions, 'amox', at(TODAY))?.id).toBe('r2')
    expect(activeRuleVersion(versions, 'amox', at(TODAY))).toBeUndefined()
    expect(eligibility(versions)).toMatchObject({ status: 'ruleSuspended' })
  })

  it('a suspended version that has ended does not hand back to an older one (compliance review)', () => {
    const versions = [rule({ id: 'r1' }), rule({ id: 'r2', version: 2, effectiveFrom: '2026-12-01', effectiveTo: '2026-12-31', status: 'Suspended' })]
    expect(eligibility(versions, 'Retail Pharmacy', '2027-01-05')).toMatchObject({ status: 'ruleSuspended', ruleVersion: 2 })
    // A suspension of a version that had not started yet leaves the version in force alone.
    const early = [rule({ id: 'r1' }), rule({ id: 'r2', version: 2, effectiveFrom: '2027-02-01', status: 'Suspended' })]
    expect(eligibility(early)).toEqual({ status: 'eligible', ruleVersion: 1 })
  })

  it('a newer approved version in force lifts the block', () => {
    const versions = [rule({ status: 'Suspended' }), rule({ id: 'r2', version: 2, effectiveFrom: TODAY })]
    expect(eligibility(versions)).toEqual({ status: 'eligible', ruleVersion: 2 })
  })
})

describe('controlled medicines (compliance review of Step 2.2)', () => {
  it('always need a pharmacist online and are blocked offline, even without the prescription flag', () => {
    const versions = [rule({ controlled: true, prescriptionRequired: false })]
    expect(eligibility(versions)).toMatchObject({ status: 'controlledRequiresPharmacist', ruleVersion: 1 })
    expect(eligibility(versions, 'Retail Pharmacy', TODAY, false)).toMatchObject({ status: 'blockedOffline' })
  })
})

describe('an approval never silently cancels a version scheduled to start later (security review of Step 2.2)', () => {
  it('finds the approved lower version the candidate would override', () => {
    const scheduled = rule({ id: 'r2', version: 2, effectiveFrom: '2027-01-01', prescriptionRequired: true })
    const versions = [rule(), scheduled]
    expect(overriddenScheduledVersion(versions, { productId: 'amox', version: 3, effectiveFrom: TODAY, effectiveTo: null }, TODAY)?.id).toBe('r2')
    expect(overriddenScheduledVersion(versions, { productId: 'amox', version: 3, effectiveFrom: TODAY, effectiveTo: '2027-01-01' }, TODAY)).toBeUndefined()
    expect(overriddenScheduledVersion(versions, { productId: 'amox', version: 3, effectiveFrom: '2027-02-01', effectiveTo: null }, TODAY)).toBeUndefined()
  })
})

describe('who moves a rule version (decided 8 Dec 2026)', () => {
  it('the Owner or a pharmacist drafts and submits; only a pharmacist approves; the Owner never does', () => {
    expect(ruleVersionMoves('Draft', OWNER, { demo: false })).toEqual(['Pending review'])
    expect(ruleVersionMoves('Pending review', OWNER, { demo: false })).toEqual(['Draft'])
    expect(ruleVersionMoves('Pending review', PHARMACIST, { demo: false })).toEqual(['Approved', 'Draft'])
  })

  it('the Owner or a pharmacist suspends an approved version; Suspended is final', () => {
    expect(ruleVersionMoves('Approved', OWNER, { demo: false })).toEqual(['Suspended'])
    expect(ruleVersionMoves('Approved', PHARMACIST, { demo: false })).toEqual(['Suspended'])
    expect(ruleVersionMoves('Suspended', PHARMACIST, { demo: false })).toEqual([])
  })

  it('staff without catalogue rights move nothing; a demo version is never approved', () => {
    for (const s of ['Draft', 'Pending review', 'Approved', 'Suspended'] as const) expect(ruleVersionMoves(s, READER, { demo: false })).toEqual([])
    expect(ruleVersionMoves('Pending review', PHARMACIST, { demo: true })).toEqual(['Draft'])
  })
})

describe('what a rule version must say', () => {
  const ok = { permittedCategories: ['Retail Pharmacy' as const], effectiveFrom: TODAY, effectiveTo: null, sourceReference: 'TMDA register, entry X', sourceAuthority: 'TMDA', sourceCheckedOn: TODAY }
  it('a complete version starting today or later has no problems', () => {
    expect(ruleVersionProblems(ok, TODAY)).toEqual([])
    expect(ruleVersionProblems({ ...ok, effectiveFrom: '2027-01-01', effectiveTo: '2027-06-01' }, TODAY)).toEqual([])
  })
  it('refuses no premises type, a past start, an end on or before the start, no source and a check in the future', () => {
    expect(ruleVersionProblems({ ...ok, permittedCategories: [] }, TODAY)).toEqual(['rule_categories_required'])
    expect(ruleVersionProblems({ ...ok, effectiveFrom: '2026-12-07' }, TODAY)).toEqual(['rule_effective_from_past'])
    expect(ruleVersionProblems({ ...ok, effectiveTo: TODAY }, TODAY)).toEqual(['rule_effective_to_before_from'])
    expect(ruleVersionProblems({ ...ok, sourceReference: '  ' }, TODAY)).toEqual(['rule_source_required'])
    expect(ruleVersionProblems({ ...ok, sourceCheckedOn: '2026-12-09' }, TODAY)).toEqual(['rule_checked_in_future'])
    expect(ruleVersionProblems({ ...ok, permittedCategories: ['ADDO', 'ADDO'] }, TODAY)).toEqual(['rule_categories_duplicate'])
  })
  it('a draft may lack the authority and checked day; a version for review must name both (spec §3.4)', () => {
    const partial = { ...ok, sourceAuthority: null, sourceCheckedOn: null }
    expect(ruleVersionProblems(partial, TODAY)).toEqual([])
    expect(ruleVersionProblems(partial, TODAY, 'review')).toEqual(['rule_source_authority_required', 'rule_source_checked_required'])
    expect(ruleVersionProblems(ok, TODAY, 'review')).toEqual([])
  })
})
