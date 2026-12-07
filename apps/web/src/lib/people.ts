import type { AppRole, CredentialDesignation, CredentialStatus } from '@hola/domain'
import { api } from './api.ts'

/** Shapes of /v1/people and /v1/credentials (Step 1.5). */
export type Assignment = { id: string; role: AppRole; premisesId: string | null; effectiveFrom: string; effectiveTo: string | null }
export type Person = {
  id: string
  fullName: string
  email: string | null
  status: 'Active' | 'Suspended'
  login: string | null
  /** Current and future assignments; ended ones are in the audit log. */
  assignments: Assignment[]
}
export type Credential = {
  id: string
  userId: string
  premisesId: string
  designation: CredentialDesignation
  registrationNumber: string
  issuingAuthority: string
  expiry: string
  status: CredentialStatus
  /** Verified and not expired today. */
  valid: boolean
  verifiedBy: string | null
  verifiedAt: string | null
  evidenceDocumentId: string | null
  createdAt: string
}
export type CredentialDetails = Pick<Credential, 'designation' | 'registrationNumber' | 'issuingAuthority' | 'expiry'>
/** What a verifier checked: verification applies only if the credential still matches it exactly. */
export type SeenCredential = CredentialDetails & { evidenceDocumentId: string }

/** Query keys. A change to someone reloads the list, their page, and the PIC choices that use roles. */
export const PEOPLE_LIST = ['people']
export const personKeys = (id: string) => [['person', id], PEOPLE_LIST, ['staff'], ['readiness']]
// ['authority']: editing or suspending your own Pharmacist credential can end your verifier status.
export const credentialKeys = (userId: string) => [['credentials', userId], ['readiness'], ['register'], ['authority']]

const P = '/v1/people'
const C = '/v1/credentials'
const enc = encodeURIComponent

export const people = {
  list: () => api<Person[]>(`${P}/users`),
  get: (id: string) => api<Person>(`${P}/users/${enc(id)}`),
  create: (b: { fullName: string; email: string | null; staffNumber: string; password: string; role: AppRole; premisesId: string | null; effectiveFrom: string }) =>
    api<Person>(`${P}/users`, { body: b }),
  update: (id: string, b: { fullName?: string; email?: string | null }) => api<Person>(`${P}/users/${enc(id)}`, { method: 'PATCH', body: b }),
  suspend: (id: string, reason: string) => api<Person>(`${P}/users/${enc(id)}/suspend`, { body: { reason } }),
  reactivate: (id: string, reason: string) => api<Person>(`${P}/users/${enc(id)}/reactivate`, { body: { reason } }),
  createLogin: (id: string, b: { staffNumber: string; password: string }) => api<Person>(`${P}/users/${enc(id)}/login`, { body: b }),
  assignRole: (id: string, b: { role: AppRole; premisesId: string | null; effectiveFrom: string; effectiveTo: string | null }) =>
    api<Assignment>(`${P}/users/${enc(id)}/roles`, { body: b }),
  endRole: (assignmentId: string, b: { lastDay: string; reason: string }) => api<Assignment>(`${P}/role-assignments/${enc(assignmentId)}/end`, { body: b }),
}

export const credentials = {
  ofUser: (userId: string) => api<Credential[]>(`${C}?userId=${enc(userId)}`),
  /** Uploads an evidence file; it is attached by id when the credential is saved. */
  uploadEvidence: (file: File) => api<{ id: string }>(`${C}/evidence`, { file }),
  record: (b: CredentialDetails & { userId: string; premisesId: string; evidenceDocumentId: string | null }) => api<Credential>(C, { body: b }),
  update: (id: string, b: Partial<CredentialDetails> & { evidenceDocumentId?: string }) => api<Credential>(`${C}/${enc(id)}`, { method: 'PATCH', body: b }),
  verify: (id: string, seen: SeenCredential) => api<Credential>(`${C}/${enc(id)}/verify`, { body: seen }),
  suspend: (id: string, reason: string) => api<Credential>(`${C}/${enc(id)}/suspend`, { body: { reason } }),
  evidenceUrl: (id: string) => `${C}/${enc(id)}/evidence`,
}

/** Credential badge tone. A verified credential past its expiry no longer counts. */
export const credentialTone = (c: Pick<Credential, 'status' | 'valid'>) =>
  c.status === 'Verified' ? (c.valid ? 'good' : 'bad') : c.status === 'Pending verification' ? 'warn' : 'bad'
