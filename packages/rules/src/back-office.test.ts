import { describe, expect, it } from 'vitest'
import { backOfficeSections, canSelectPremises, premisesChoice } from './index.ts'

const as = (...assignments: Array<[string, string | null]>) => ({
  userId: 'u',
  assignments: assignments.map(([role, premisesId]) => ({ role: role as never, premisesId })),
})

describe('back-office navigation (Step 1.8)', () => {
  it('an Owner sees every section', () => {
    expect(backOfficeSections(as(['Owner', null]))).toEqual(['home', 'organization', 'people', 'audit'])
  })
  it('a General Manager sees structure, staff and their premises\' audit log', () => {
    expect(backOfficeSections(as(['General Manager', 'p1']))).toEqual(['home', 'organization', 'people', 'audit'])
  })
  it('a System Administrator sees the audit log but no business screens', () => {
    expect(backOfficeSections(as(['System Administrator', null]))).toEqual(['home', 'audit'])
  })
  it('counter staff see only the home page', () => {
    for (const role of ['Superintendent / PIC', 'PharmTech', 'Inventory Officer', 'Cashier'])
      expect(backOfficeSections(as([role, 'p1']))).toEqual(['home'])
  })
})

describe('premises selector (AC-02: staff locked to assigned premises)', () => {
  it('an Owner picks any premises', () => {
    expect(premisesChoice(as(['Owner', null]))).toEqual({ kind: 'any' })
    expect(canSelectPremises(as(['Owner', null]), 'p9')).toBe(true)
  })
  it('staff pick only among their assigned premises', () => {
    const s = as(['Cashier', 'p1'], ['General Manager', 'p2'], ['PharmTech', 'p1'])
    expect(premisesChoice(s)).toEqual({ kind: 'assigned', premisesIds: ['p1', 'p2'] })
    expect(canSelectPremises(s, 'p2')).toBe(true)
    expect(canSelectPremises(s, 'p3')).toBe(false)
  })
  it('a System Administrator, or staff with no assignment, get no premises (fails closed)', () => {
    expect(premisesChoice(as(['System Administrator', null]))).toEqual({ kind: 'none' })
    expect(canSelectPremises(as(['System Administrator', null]), 'p1')).toBe(false)
    expect(premisesChoice(as())).toEqual({ kind: 'none' })
    expect(premisesChoice(as(['Cashier', null]))).toEqual({ kind: 'none' })
  })
})
