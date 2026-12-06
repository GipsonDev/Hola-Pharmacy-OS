import type { LicenceStatus, LocationKind, ObligationKind, PremisesCategory } from '@hola/domain'
import type { ObligationState, ReadinessCode, ReadinessKey } from '@hola/rules'
import { api } from './api.ts'

/** Shapes of /v1/organization (Steps 1.4 and 1.6). */
export type LegalEntity = { id: string; legalName: string; tin: string | null }
export type Premises = {
  id: string
  legalEntityId: string
  code: string
  name: string
  category: PremisesCategory
  status: 'Active' | 'Inactive'
  licenceStatus: LicenceStatus
  licenceNumber: string | null
  licenceExpiry: string | null
  picAssignment: string | null
  picUserId: string | null
  licenceEvidenceDocumentId: string | null
  licenceVerifiedBy: string | null
  licenceVerifiedAt: string | null
  sellingEnabled: boolean
  sellingChangedBy: string | null
  sellingChangedAt: string | null
  region: string | null
}
export type Warehouse = { id: string; legalEntityId: string; name: string; authorizationStatus: LicenceStatus }
export type StockLocation = { id: string; premisesId: string | null; warehouseId: string | null; name: string; kind: LocationKind; sellable: boolean }
export type ReadinessFix = 'attach_licence_evidence' | 'verify_licence' | 'renew_licence' | 'name_pic' | 'verify_pic_credential' | 'enable_selling'
export type Readiness = {
  premisesId: string
  ready: boolean
  sellingEnabled: boolean
  items: Array<{ key: ReadinessKey; ready: boolean; code: ReadinessCode | null; fix: ReadinessFix | null }>
  sellingBlockers: Array<{ code: string }>
}
export type Obligation = {
  id: string
  premisesId: string
  kind: ObligationKind
  title: string
  dueOn: string
  status: 'Open' | 'Done'
  state: ObligationState
  note: string | null
  completedBy: string | null
  completedAt: string | null
}
export type Reminder = {
  kind: 'Licence renewal' | 'Credential renewal'
  dueOn: string
  state: ObligationState
  source: { type: 'licence'; premisesId: string } | { type: 'credential'; credentialId: string; userId: string }
}
export type Register = { obligations: Obligation[]; reminders: Reminder[] }
export type StaffMember = {
  id: string
  fullName: string
  status: 'Active' | 'Suspended'
  assignments: Array<{ id: string; role: string; premisesId: string | null; effectiveFrom: string; effectiveTo: string | null }>
}

/** Query keys. A change at a premises reloads everything that shows it. */
export const PREMISES_LIST = ['premises-list']
export const premisesKeys = (id: string) => [['premises', id], ['readiness', id], ['register', id], PREMISES_LIST]

/** Badge tone for a licence or authorization status. */
export const licenceTone = (s: LicenceStatus) => (s === 'Verified' ? 'good' : s === 'Expired / suspended' ? 'bad' : 'warn')

const O = '/v1/organization'
const premisesPath = (id: string) => `${O}/premises/${encodeURIComponent(id)}`

export const org = {
  legalEntities: () => api<LegalEntity[]>(`${O}/legal-entities`),
  createLegalEntity: (b: { legalName: string; tin: string | null }) => api<LegalEntity>(`${O}/legal-entities`, { body: b }),
  updateLegalEntity: (id: string, b: { legalName?: string; tin?: string | null }) =>
    api<LegalEntity>(`${O}/legal-entities/${encodeURIComponent(id)}`, { method: 'PATCH', body: b }),

  premisesList: () => api<Premises[]>(`${O}/premises`),
  premises: (id: string) => api<Premises>(premisesPath(id)),
  createPremises: (b: { legalEntityId: string; code: string; name: string; category: PremisesCategory; region: string | null }) =>
    api<Premises>(`${O}/premises`, { body: b }),
  updatePremises: (id: string, b: { name?: string; status?: 'Active' | 'Inactive'; licenceNumber?: string | null; licenceExpiry?: string | null; region?: string | null }) =>
    api<Premises>(premisesPath(id), { method: 'PATCH', body: b }),

  warehouses: () => api<Warehouse[]>(`${O}/warehouses`),
  createWarehouse: (b: { legalEntityId: string; name: string }) => api<Warehouse>(`${O}/warehouses`, { body: b }),
  updateWarehouse: (id: string, b: { name: string }) => api<Warehouse>(`${O}/warehouses/${encodeURIComponent(id)}`, { method: 'PATCH', body: b }),

  locations: (where: { premisesId: string } | { warehouseId: string }) =>
    api<StockLocation[]>('premisesId' in where ? `${premisesPath(where.premisesId)}/locations` : `${O}/warehouses/${encodeURIComponent(where.warehouseId)}/locations`),
  createLocation: (b: ({ premisesId: string } | { warehouseId: string }) & { name: string; kind: LocationKind; sellable?: boolean }) =>
    api<StockLocation>(`${O}/locations`, { body: b }),
  updateLocation: (id: string, b: { name?: string; sellable?: boolean }) => api<StockLocation>(`${O}/locations/${encodeURIComponent(id)}`, { method: 'PATCH', body: b }),

  readiness: (id: string) => api<Readiness>(`${premisesPath(id)}/readiness`),
  attachLicenceEvidence: (id: string, file: File) => api<Premises>(`${premisesPath(id)}/licence-evidence`, { file }),
  licenceEvidenceUrl: (id: string) => `${premisesPath(id)}/licence-evidence`,
  verifyLicence: (id: string, b: { licenceNumber: string; licenceExpiry: string; evidenceDocumentId: string }) =>
    api<Premises>(`${premisesPath(id)}/licence/verify`, { body: b }),
  suspendLicence: (id: string, reason: string) => api<Premises>(`${premisesPath(id)}/licence/suspend`, { body: { reason } }),
  namePic: (id: string, userId: string) => api<Premises>(`${premisesPath(id)}/pic`, { body: { userId } }),
  enableSelling: (id: string) => api<Premises>(`${premisesPath(id)}/selling/enable`, { body: {} }),
  disableSelling: (id: string, reason: string) => api<Premises>(`${premisesPath(id)}/selling/disable`, { body: { reason } }),

  register: (id: string) => api<Register>(`${premisesPath(id)}/obligations`),
  addObligation: (id: string, b: { kind: ObligationKind; title: string; dueOn: string }) => api<Obligation>(`${premisesPath(id)}/obligations`, { body: b }),
  completeObligation: (id: string, note: string) =>
    api<Obligation>(`${O}/obligations/${encodeURIComponent(id)}/complete`, { body: note.trim() ? { note: note.trim() } : {} }),

  /** Whether the caller verifies licences and credentials (a Superintendent / PIC with a valid Pharmacist credential). */
  authority: (premisesId: string) =>
    api<{ premisesId: string; restrictedDispensing: boolean; verifiesCredentials: boolean }>(`/v1/credentials/authority?premisesId=${encodeURIComponent(premisesId)}`),
  staff: () => api<StaffMember[]>('/v1/people/users'),
}
