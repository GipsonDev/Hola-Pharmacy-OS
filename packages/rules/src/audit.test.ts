import { describe, expect, it } from 'vitest'
import { auditScope, canManageAudit } from './index.ts'

const as = (...assignments: Array<[string, string | null]>) => ({
  userId: 'u',
  assignments: assignments.map(([role, premisesId]) => ({ role: role as never, premisesId })),
})

describe('audit log access (spec §14.3, Step 1.7 decision 3a)', () => {
  it('an Owner or a System Administrator reads the whole organization and manages the chain', () => {
    for (const role of ['Owner', 'System Administrator']) {
      expect(auditScope(as([role, null]))).toEqual({ kind: 'organization' })
      expect(canManageAudit(as([role, null]))).toBe(true)
    }
  })
  it('a General Manager reads only their premises\' events and cannot verify, export or checkpoint', () => {
    expect(auditScope(as(['General Manager', 'p1'], ['General Manager', 'p2'], ['Cashier', 'p3']))).toEqual({ kind: 'premises', premisesIds: ['p1', 'p2'] })
    expect(canManageAudit(as(['General Manager', 'p1']))).toBe(false)
  })
  it('anyone else reads nothing', () => {
    for (const role of ['Superintendent / PIC', 'PharmTech', 'Inventory Officer', 'Cashier']) {
      expect(auditScope(as([role, 'p1']))).toBeNull()
      expect(canManageAudit(as([role, 'p1']))).toBe(false)
    }
    expect(auditScope(as())).toBeNull()
  })
})
