import type { StaffAccess } from './identity.ts'

/**
 * Who may read the audit log (spec §14.3, AC-27; Phase 1 Step 1.7, decided 6 Dec 2026, 3a):
 * an Owner or a System Administrator reads the whole organization's log; a General Manager reads
 * the events recorded at their premises (never organization-wide events); nobody else reads it.
 */
export type AuditScope = { kind: 'organization' } | { kind: 'premises'; premisesIds: string[] } | null

const has = (s: StaffAccess, role: string) => s.assignments.some((a) => a.role === role)

export function auditScope(s: StaffAccess): AuditScope {
  if (has(s, 'Owner') || has(s, 'System Administrator')) return { kind: 'organization' }
  const premisesIds = [...new Set(s.assignments.filter((a) => a.role === 'General Manager' && a.premisesId).map((a) => a.premisesId!))]
  return premisesIds.length ? { kind: 'premises', premisesIds } : null
}

/** Verifying the chain, recording a checkpoint and exporting: an Owner or a System Administrator. */
export function canManageAudit(s: StaffAccess): boolean {
  return has(s, 'Owner') || has(s, 'System Administrator')
}
