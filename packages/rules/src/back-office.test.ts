import { describe, expect, it } from 'vitest'
import { backOfficeSections, canSelectPremises, picCandidates, premisesChoice } from './index.ts'

const as = (...assignments: Array<[string, string | null]>) => ({
  userId: 'u',
  assignments: assignments.map(([role, premisesId]) => ({ role: role as never, premisesId })),
})

describe('back-office navigation (Step 1.8)', () => {
  it('an Owner sees every section', () => {
    expect(backOfficeSections(as(['Owner', null]))).toEqual(['home', 'organization', 'premises', 'catalogue', 'inventory', 'people', 'audit'])
  })
  it('a General Manager sees structure, their premises, staff and their premises\' audit log', () => {
    expect(backOfficeSections(as(['General Manager', 'p1']))).toEqual(['home', 'organization', 'premises', 'catalogue', 'inventory', 'people', 'audit'])
  })
  it('a Superintendent / PIC sees their premises (activation, Compliance Register), nothing else', () => {
    expect(backOfficeSections(as(['Superintendent / PIC', 'p1']))).toEqual(['home', 'premises', 'catalogue', 'inventory'])
  })
  it('a System Administrator sees the audit log but no business screens', () => {
    expect(backOfficeSections(as(['System Administrator', null]))).toEqual(['home', 'catalogue', 'audit'])
  })
  it('counter staff see the catalogue and the inventory of their premises (Step 2.5 PR C1: they count stock)', () => {
    for (const role of ['PharmTech', 'Inventory Officer', 'Cashier']) expect(backOfficeSections(as([role, 'p1']))).toEqual(['home', 'catalogue', 'inventory'])
    expect(backOfficeSections({ userId: 'u', assignments: [] })).toEqual(['home'])
  })
})

describe('who may be named pharmacist-in-charge (AC-03, same rule as the API)', () => {
  const user = (id: string, status: string, ...assignments: Array<[string, string | null, string, string | null]>) => ({
    id,
    status,
    assignments: assignments.map(([role, premisesId, effectiveFrom, effectiveTo]) => ({ role, premisesId, effectiveFrom, effectiveTo })),
  })
  const today = '2026-12-06'
  it('an active user holding the Superintendent / PIC role at this premises today', () => {
    const users = [
      user('ok', 'Active', ['Superintendent / PIC', 'p1', '2026-01-01', null]),
      user('ends-today', 'Active', ['Superintendent / PIC', 'p1', '2026-01-01', '2026-12-06']),
      user('suspended', 'Suspended', ['Superintendent / PIC', 'p1', '2026-01-01', null]),
      user('elsewhere', 'Active', ['Superintendent / PIC', 'p2', '2026-01-01', null]),
      user('other-role', 'Active', ['General Manager', 'p1', '2026-01-01', null]),
      user('ended', 'Active', ['Superintendent / PIC', 'p1', '2026-01-01', '2026-12-05']),
      user('future', 'Active', ['Superintendent / PIC', 'p1', '2026-12-07', null]),
    ]
    expect(picCandidates(users, 'p1', today).map((u) => u.id)).toEqual(['ok', 'ends-today'])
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
