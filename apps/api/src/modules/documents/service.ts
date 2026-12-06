/**
 * Uploaded documents (Step 1.5 PR B): evidence for professional credentials. The bytes go to a
 * DocumentStore; the `documents` row records type, size, SHA-256 and key. Rows are never changed or
 * deleted. Other modules use these functions, never the table.
 */
import { createHash, randomUUID } from 'node:crypto'
import { withTenant, type Sql, type TransactionSql } from '@hola/db'
import type { AppRole } from '@hola/domain'
import type { Caller } from '../identity/caller.ts'
import { appendAudit } from '../audit/service.ts'
import type { DocumentStore } from './store.ts'

export class DocumentError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}

export type DocumentsDeps = { sql: Sql; store: DocumentStore }
export type DocumentKind = 'Credential evidence' | 'Licence evidence'
export type DocumentContentType = 'application/pdf' | 'image/jpeg' | 'image/png'
export const DOCUMENT_CONTENT_TYPES: ReadonlyArray<DocumentContentType> = ['application/pdf', 'image/jpeg', 'image/png']
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024
/** Uploads per person per business day. */
export const MAX_UPLOADS_PER_DAY = 50

export type DocumentView = { id: string; contentType: DocumentContentType; sizeBytes: number; sha256: string; uploadedAt: string }

/** The type the bytes really are (magic numbers), or null. */
export function sniffContentType(bytes: Buffer): DocumentContentType | null {
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  return null
}

function actingRole(c: Caller): AppRole | null {
  for (const r of ['Owner', 'Superintendent / PIC', 'General Manager'] as const) if (c.roles.includes(r)) return r
  return c.roles[0] ?? null
}

/**
 * Stores credential evidence uploaded by the caller. The declared type must be allowed and match the
 * content. The file is written first; if recording it fails, the file is removed.
 */
export async function uploadEvidence(deps: DocumentsDeps, c: Caller, kind: DocumentKind, declaredType: string, bytes: Buffer): Promise<DocumentView> {
  if (!(DOCUMENT_CONTENT_TYPES as readonly string[]).includes(declaredType)) throw new DocumentError(415, 'unsupported_document_type')
  if (bytes.length === 0) throw new DocumentError(400, 'invalid_body')
  if (bytes.length > MAX_DOCUMENT_BYTES) throw new DocumentError(413, 'document_too_large')
  if (sniffContentType(bytes) !== declaredType) throw new DocumentError(415, 'document_type_mismatch')

  // A daily quota per person, on top of the per-address rate limit: uploads are stored until cleaned up.
  const [{ n }] = (await withTenant(deps.sql, c.organizationId, (t) => t`
    select count(*)::int as n from documents
    where uploaded_by = ${c.userId} and (uploaded_at at time zone 'Africa/Dar_es_Salaam')::date = app_business_day()`)) as unknown as [{ n: number }]
  if (n >= MAX_UPLOADS_PER_DAY) throw new DocumentError(429, 'upload_quota')

  const id = randomUUID()
  const key = `${c.organizationId}/${id}`
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  await deps.store.put(key, bytes)
  try {
    return await withTenant(deps.sql, c.organizationId, async (t) => {
      const [r] = await t`
        insert into documents (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by)
        values (${id}, ${c.organizationId}, ${kind}, ${declaredType}, ${bytes.length}, ${sha256}, ${key}, ${c.userId})
        returning to_char(uploaded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as uploaded_at`
      await appendAudit(t, c.organizationId, {
        actorUserId: c.userId,
        actorRole: actingRole(c),
        action: 'document.uploaded',
        entityType: 'document',
        entityId: id,
        after: { kind, contentType: declaredType, sizeBytes: bytes.length, sha256 },
      })
      return { id, contentType: declaredType as DocumentContentType, sizeBytes: bytes.length, sha256, uploadedAt: r!.uploaded_at as string }
    })
  } catch (e) {
    await deps.store.remove(key).catch(() => {})
    throw e
  }
}

/**
 * A document the caller may attach as evidence: credential evidence of their organization (RLS) that
 * they uploaded themselves, so a document id seen elsewhere cannot be attached by someone else.
 */
export async function evidenceForAttachment(t: TransactionSql, c: Caller, documentId: string, kind: DocumentKind = 'Credential evidence'): Promise<void> {
  const [d] = await t`select uploaded_by from documents where id = ${documentId} and kind = ${kind}`
  if (!d || d.uploaded_by !== c.userId) throw new DocumentError(404, 'document_not_found')
}

/** The stored bytes of a document, checked against the recorded SHA-256. */
export async function readDocument(
  deps: DocumentsDeps,
  t: TransactionSql,
  documentId: string,
): Promise<{ contentType: DocumentContentType; bytes: Buffer }> {
  const [d] = await t`select content_type, sha256, storage_key from documents where id = ${documentId}`
  if (!d) throw new DocumentError(404, 'document_not_found')
  const bytes = await deps.store.get(d.storage_key as string)
  if (!bytes) throw new Error(`Document ${documentId} is recorded but missing from storage`)
  if (createHash('sha256').update(bytes).digest('hex') !== d.sha256) throw new Error(`Document ${documentId} does not match its recorded SHA-256`)
  return { contentType: d.content_type as DocumentContentType, bytes }
}
