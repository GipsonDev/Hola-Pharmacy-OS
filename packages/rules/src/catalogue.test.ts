import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import type { AppRole, Pack, ProductLifecycle } from '@hola/domain'
import {
  CLINICAL_FIELDS,
  catalogueRights,
  clinicalDetailsEditable,
  detailsEditable,
  gtinProblem,
  lifecycleMoves,
  packLadder,
  packProblems,
  type CatalogueActor,
} from './catalogue.ts'
import { baseUnits, validatePacks } from './uom.ts'
import type { StaffAccess } from './identity.ts'
import type { CredentialFacts } from './credentials.ts'

const TODAY = '2026-12-07'
const staff = (userId: string, ...a: Array<[AppRole, string | null]>): StaffAccess => ({
  userId,
  assignments: a.map(([role, premisesId]) => ({ role, premisesId })),
})
const pharmacist = (userId: string, over: Partial<CredentialFacts> = {}): CredentialFacts => ({
  userId,
  premisesId: 'p1',
  designation: 'Pharmacist',
  status: 'Verified',
  expiry: '2028-01-01',
  ...over,
})
const TAB: Pack = { code: 'TAB', label: 'Tablet', factor: 1 }
const STRIP: Pack = { code: 'STRIP', label: 'Strip', factor: 10 }
const BOX: Pack = { code: 'BOX', label: 'Box', factor: 100 }

describe('pack hierarchy (AC-09)', () => {
  it('1 box = 10 strips = 100 tablets', () => {
    expect(packProblems([BOX, STRIP, TAB])).toEqual([])
    expect(baseUnits(1, BOX)).toBe(100)
    expect(packLadder([TAB, BOX, STRIP])).toEqual([
      { code: 'BOX', label: 'Box', factor: 100, contains: { count: 10, code: 'STRIP' } },
      { code: 'STRIP', label: 'Strip', factor: 10, contains: { count: 10, code: 'TAB' } },
      { code: 'TAB', label: 'Tablet', factor: 1, contains: null },
    ])
  })

  it('pack-break: selling 1 strip from a box deducts 10 base units, the same unit the box is held in', () => {
    // Stock is held per batch in base units, so breaking a box never creates a new batch (spec §6.4).
    const batchOnHand = baseUnits(2, BOX)
    expect(batchOnHand - baseUnits(1, STRIP)).toBe(190)
    expect(batchOnHand - baseUnits(3, TAB)).toBe(197)
  })

  it('refuses invalid factors: 0, 2.5, negative, not a whole number', () => {
    for (const factor of [0, 2.5, -1, Number.NaN, 2 ** 53]) {
      expect(packProblems([TAB, { code: 'BOX', label: 'Box', factor }]).map((p) => p.code)).toContain('pack_factor_invalid')
    }
  })

  it('needs exactly one base unit (factor 1)', () => {
    expect(packProblems([STRIP, BOX]).map((p) => p.code)).toEqual(['pack_base_missing'])
    expect(packProblems([TAB, { ...TAB, code: 'PIECE' }]).map((p) => p.code)).toContain('pack_base_missing')
  })

  it('refuses two packs of the same size and duplicate codes', () => {
    expect(packProblems([TAB, STRIP, { code: 'BLISTER', label: 'Blister', factor: 10 }])).toContainEqual({ code: 'pack_factor_duplicate', pack: 'BLISTER' })
    expect(packProblems([TAB, STRIP, { ...BOX, code: 'STRIP' }])).toContainEqual({ code: 'pack_code_duplicate', pack: 'STRIP' })
  })

  it('each pack holds a whole number of the next smaller pack, so breaking it gives whole units', () => {
    expect(packProblems([TAB, STRIP, { code: 'BOX', label: 'Box', factor: 25 }])).toContainEqual({ code: 'pack_not_whole_multiple', pack: 'BOX' })
    expect(packProblems([TAB, { code: 'BOX', label: 'Box of 21', factor: 21 }, { code: 'STRIP', label: 'Strip of 7', factor: 7 }])).toEqual([])
  })

  it('pack codes are short upper-case codes and labels are not blank', () => {
    expect(packProblems([TAB, { ...STRIP, code: 'strip' }])).toContainEqual({ code: 'pack_code_invalid', pack: 'strip' })
    expect(packProblems([TAB, { ...STRIP, label: '  ' }])).toContainEqual({ code: 'pack_label_required', pack: 'STRIP' })
  })

  it('validatePacks reports the same problems in words', () => {
    expect(validatePacks([BOX, STRIP, TAB])).toEqual([])
    expect(validatePacks([BOX])).toHaveLength(1)
  })

  it('property: any ladder of whole multiples is valid and converts exactly', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 2, max: 12 }), { minLength: 0, maxLength: 3 }), fc.integer({ min: 1, max: 50 }), (multipliers, qty) => {
        let factor = 1
        const packs: Pack[] = [{ code: 'P0', label: 'Unit', factor: 1 }]
        multipliers.forEach((m, i) => {
          factor *= m
          packs.push({ code: `P${i + 1}`, label: `Pack ${i + 1}`, factor })
        })
        expect(packProblems(packs)).toEqual([])
        const top = packs[packs.length - 1]!
        expect(baseUnits(qty, top)).toBe(qty * top.factor)
      }),
    )
  })
})

describe('GTIN kept exactly as supplied (spec §6.3)', () => {
  it('accepts GTIN-8, -12, -13 and -14 with a correct check digit', () => {
    expect(gtinProblem('96385074')).toBeNull()
    expect(gtinProblem('036000291452')).toBeNull()
    expect(gtinProblem('4006381333931')).toBeNull()
    expect(gtinProblem('10614141000415')).toBeNull()
  })
  it('refuses a wrong check digit, other lengths, spaces and letters; never "fixes" them', () => {
    expect(gtinProblem('4006381333932')).toBe('gtin_check_digit')
    expect(gtinProblem('400638133393')).toBe('gtin_check_digit')
    expect(gtinProblem('12345')).toBe('gtin_format')
    expect(gtinProblem(' 4006381333931')).toBe('gtin_format')
    expect(gtinProblem('40063813339A1')).toBe('gtin_format')
  })
})

describe('catalogue rights (decided 7 Dec 2026)', () => {
  const owner = staff('o', ['Owner', null])
  const pic = staff('p', ['Superintendent / PIC', 'p1'])
  const gm = staff('g', ['General Manager', 'p1'])
  const cashier = staff('c', ['Cashier', 'p1'])

  it('a pharmacist approver is a Superintendent / PIC with a valid Pharmacist credential', () => {
    expect(catalogueRights(pic, [pharmacist('p')], TODAY)).toMatchObject({ edit: true, approver: true, owner: false })
    expect(catalogueRights(pic, [pharmacist('p', { status: 'Pending verification' })], TODAY).approver).toBe(false)
    expect(catalogueRights(pic, [pharmacist('p', { expiry: TODAY })], TODAY).approver).toBe(false)
    expect(catalogueRights(pic, [pharmacist('p', { designation: 'Pharmaceutical Technologist' })], TODAY).approver).toBe(false)
  })
  it('the Owner edits and activates but is never an approver by role (app role ≠ professional authority)', () => {
    expect(catalogueRights(owner, [], TODAY)).toEqual({ edit: true, approver: false, owner: true })
    expect(catalogueRights(owner, [pharmacist('o')], TODAY).approver).toBe(false)
  })
  it('a GM or cashier only reads', () => {
    expect(catalogueRights(gm, [pharmacist('g')], TODAY)).toEqual({ edit: false, approver: false, owner: false })
    expect(catalogueRights(cashier, [], TODAY)).toEqual({ edit: false, approver: false, owner: false })
  })
})

describe('lifecycle moves (spec §6.5; decided 7 Dec 2026)', () => {
  const OWNER: CatalogueActor = { edit: true, approver: false, owner: true }
  const APPROVER: CatalogueActor = { edit: true, approver: true, owner: false }
  const BOTH: CatalogueActor = { edit: true, approver: true, owner: true }
  const READER: CatalogueActor = { edit: false, approver: false, owner: false }
  const moves = (from: ProductLifecycle, a: CatalogueActor, suspendedByApprover = false) => lifecycleMoves(from, a, { suspendedByApprover, demo: false })

  it('one pharmacist reviews and approves, as two steps; the Owner cannot', () => {
    expect(moves('Draft', APPROVER)).toEqual(['Reviewed', 'Withdrawn'])
    expect(moves('Reviewed', APPROVER)).toEqual(['Approved', 'Draft', 'Withdrawn'])
    expect(moves('Draft', OWNER)).toEqual(['Withdrawn'])
    expect(moves('Reviewed', OWNER)).toEqual(['Withdrawn'])
  })
  it('only the Owner makes an Approved product Active', () => {
    expect(moves('Approved', OWNER)).toEqual(['Active', 'Withdrawn'])
    expect(moves('Approved', APPROVER)).toEqual(['Withdrawn'])
  })
  it('the Owner or a pharmacist suspends or withdraws an Active product', () => {
    expect(moves('Active', OWNER)).toEqual(['Suspended', 'Withdrawn'])
    expect(moves('Active', APPROVER)).toEqual(['Suspended', 'Withdrawn'])
  })
  it("a pharmacist's suspension is lifted only by a pharmacist; the Owner's by the Owner", () => {
    expect(moves('Suspended', OWNER, true)).toEqual(['Withdrawn'])
    expect(moves('Suspended', APPROVER, true)).toEqual(['Active', 'Withdrawn'])
    expect(moves('Suspended', OWNER, false)).toEqual(['Active', 'Withdrawn'])
    expect(moves('Suspended', APPROVER, false)).toEqual(['Withdrawn'])
    expect(moves('Suspended', BOTH, true)).toEqual(['Active', 'Withdrawn'])
  })
  it('a demo product is never approved (compliance review of Step 2.1)', () => {
    expect(lifecycleMoves('Reviewed', APPROVER, { suspendedByApprover: false, demo: true })).toEqual(['Draft', 'Withdrawn'])
  })
  it('after approval only a pharmacist edits brand, storage, pack labels and GTINs', () => {
    expect(detailsEditable('Draft', OWNER)).toBe(true)
    expect(detailsEditable('Reviewed', OWNER)).toBe(true)
    for (const s of ['Approved', 'Active', 'Suspended'] as const) {
      expect(detailsEditable(s, OWNER)).toBe(false)
      expect(detailsEditable(s, APPROVER)).toBe(true)
    }
    expect(detailsEditable('Withdrawn', BOTH)).toBe(false)
    expect(detailsEditable('Draft', READER)).toBe(false)
  })
  it('Withdrawn is final, and a reader moves nothing', () => {
    expect(moves('Withdrawn', BOTH)).toEqual([])
    for (const from of ['Draft', 'Reviewed', 'Approved', 'Active', 'Suspended'] as const) expect(moves(from, READER)).toEqual([])
  })
  it('clinical details are editable only before approval', () => {
    expect(CLINICAL_FIELDS).toEqual(['genericName', 'strength', 'dosageForm', 'route', 'baseUnit', 'registrationReference', 'manufacturer', 'category'])
    expect(clinicalDetailsEditable('Draft')).toBe(true)
    expect(clinicalDetailsEditable('Reviewed')).toBe(true)
    for (const s of ['Approved', 'Active', 'Suspended', 'Withdrawn'] as const) expect(clinicalDetailsEditable(s)).toBe(false)
  })
})
