import type { AppRole } from '@hola/domain'
import { api } from './api.ts'

/** Shapes of /v1/audit (Step 1.7). */
export type AuditEvent = {
  chainPosition: number
  occurredAt: string
  actorUserId: string | null
  actorRole: AppRole | null
  premisesId: string | null
  terminalId: string | null
  action: string
  entityType: string
  entityId: string
  reason: string | null
  correlationId: string | null
  recordHash: string
  /** Covered by the keyed chain (false: written before Step 1.7). */
  keyed: boolean
}
export type AuditPage = { events: AuditEvent[]; nextBefore: number | null }
export type BreakReason = 'gap' | 'link' | 'hash' | 'downgrade' | 'unknown_key' | 'checkpoint_mismatch' | 'truncated'
export type ChainHead = { position: number; hash: string } | null
export type ChainReport =
  | { ok: true; length: number; head: ChainHead; keyedFrom: number | null; checkpoints: number }
  | { ok: false; brokenAt: number; reason: BreakReason; length: number }

/** Filters as the API takes them; empty ones are left out. Days are business days in Dar es Salaam. */
export type AuditFilters = { actorUserId: string; premisesId: string; action: string; entityType: string; entityId: string; from: string; to: string }
export const NO_FILTERS: AuditFilters = { actorUserId: '', premisesId: '', action: '', entityType: '', entityId: '', from: '', to: '' }

export function filterQuery(f: AuditFilters, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries({ ...f, ...extra })) if (v.trim()) q.set(k, v.trim())
  return q.toString()
}

const A = '/v1/audit'
export const PAGE_SIZE = 50

export const audit = {
  events: (f: AuditFilters, before?: number) =>
    api<AuditPage>(`${A}/events?${filterQuery(f, { limit: String(PAGE_SIZE), ...(before ? { before: String(before) } : {}) })}`),
  /** A download link: exporting is itself recorded in the log (Owner or System Administrator). */
  csvUrl: (f: AuditFilters) => `${A}/events.csv?${filterQuery(f)}`,
  verify: () => api<ChainReport>(`${A}/verify`, { body: {} }),
  checkpoint: () => api<{ checkpoint: NonNullable<ChainHead>; report: ChainReport }>(`${A}/checkpoints`, { body: {} }),
}

/** Actions recorded in the chain, for the filter's suggestions (the labels are in the i18n files). */
export const AUDIT_ACTIONS = [
  'organization.created',
  'legal_entity.created',
  'legal_entity.updated',
  'premises.created',
  'premises.updated',
  'premises.licence_evidence_attached',
  'premises.licence_evidence_viewed',
  'premises.licence_verified',
  'premises.licence_suspended',
  'premises.pic_named',
  'premises.selling_enabled',
  'premises.selling_disabled',
  'warehouse.created',
  'warehouse.updated',
  'stock_location.created',
  'stock_location.updated',
  'compliance_obligation.added',
  'compliance_obligation.completed',
  'user.created',
  'user.updated',
  'user.login_created',
  'user.suspended',
  'user.reactivated',
  'role.assigned',
  'role.ended',
  'credential.recorded',
  'credential.updated',
  'credential.verified',
  'credential.suspended',
  'credential.evidence_viewed',
  'catalogue.product_created',
  'catalogue.product_updated',
  'catalogue.pack_added',
  'catalogue.pack_updated',
  'catalogue.pack_retired',
  'catalogue.product_reviewed',
  'catalogue.product_returned_to_draft',
  'catalogue.product_approved',
  'catalogue.product_activated',
  'catalogue.product_suspended',
  'catalogue.product_reactivated',
  'catalogue.product_withdrawn',
  'catalogue.rule_version_drafted',
  'catalogue.rule_version_updated',
  'catalogue.rule_version_submitted',
  'catalogue.rule_version_returned_to_draft',
  'catalogue.rule_version_approved',
  'catalogue.rule_version_suspended',
  'catalogue.tax_code_set',
  'catalogue.assortment_added',
  'catalogue.assortment_updated',
  'catalogue.assortment_authorized',
  'catalogue.assortment_declined',
  'catalogue.assortment_authorization_withdrawn',
  'catalogue.price_set',
  'catalogue.price_cancelled',
  'inventory.posted',
  'inventory.batch_created',
  'inventory.batch_status_changed',
  'inventory.count_opened',
  'inventory.count_submitted',
  'inventory.count_approved',
  'inventory.count_rejected',
  'inventory.count_cancelled',
  'inventory.reversed',
  'document.uploaded',
  'terminal.registered',
  'terminal.enrolled',
  'terminal.revoked',
  'audit.exported',
  'audit.verified',
  'audit.checkpoint_recorded',
] as const

/** i18n key of an action's label ("premises.pic_named" → "auditAction.premises_pic_named"). */
export const actionKey = (action: string) => `auditAction.${action.replace(/\./g, '_')}`
