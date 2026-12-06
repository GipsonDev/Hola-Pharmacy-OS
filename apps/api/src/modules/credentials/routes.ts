import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { CREDENTIAL_DESIGNATIONS, errorMessage, preferredLang } from '@hola/domain'
import { callerOf } from '../identity/caller.ts'
import type { Identity } from '../identity/routes.ts'
import { DocumentError, uploadEvidence } from '../documents/service.ts'
import { registerUploadRoute } from '../documents/upload.ts'
import * as credentials from './service.ts'

/** Error in the caller's language (Accept-Language: sw → Kiswahili, otherwise English). */
function fail(req: FastifyRequest, reply: FastifyReply, e: unknown) {
  if (!(e instanceof credentials.CredentialError) && !(e instanceof DocumentError)) throw e
  const lang = preferredLang(req.headers['accept-language'])
  return reply.status(e.status).send({ error: { code: e.code, message: errorMessage(e.code, lang) } })
}

const uuid = z.string().uuid()
const isCalendarDay = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && d.getUTCFullYear() >= 1900
}
const dayString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDay)
const registrationNumber = z.string().trim().min(1).max(60)
const issuingAuthority = z.string().trim().min(1).max(120)

// .strict(): unknown fields (status, verifiedBy, organizationId…) are refused, not ignored.
const newCredential = z
  .object({
    userId: uuid,
    premisesId: uuid,
    designation: z.enum(CREDENTIAL_DESIGNATIONS),
    registrationNumber,
    issuingAuthority,
    expiry: dayString,
    evidenceDocumentId: uuid.nullable().optional(),
  })
  .strict()
const credentialChange = z
  .object({
    designation: z.enum(CREDENTIAL_DESIGNATIONS).optional(),
    registrationNumber: registrationNumber.optional(),
    issuingAuthority: issuingAuthority.optional(),
    expiry: dayString.optional(),
    evidenceDocumentId: uuid.optional(),
  })
  .strict()
// Verifying names exactly what the verifier checked; a credential changed since is refused.
const seenCredential = z
  .object({
    designation: z.enum(CREDENTIAL_DESIGNATIONS),
    registrationNumber,
    issuingAuthority,
    expiry: dayString,
    evidenceDocumentId: uuid,
  })
  .strict()
const suspension = z.object({ reason: z.string().trim().min(3).max(200) }).strict()
const listQuery = z.object({ userId: uuid.optional(), premisesId: uuid.optional() }).strict()
const authorityQuery = z.object({ premisesId: uuid }).strict()

export type CredentialsRouteDeps = credentials.CredentialsDeps & { identity: Pick<Identity, 'authenticate' | 'originGuard'> }

/** Routes under /v1/credentials; registered behind the identity caller hook (signed in, MFA where required). */
export function credentialsRoutes(deps: CredentialsRouteDeps): FastifyPluginAsync {
  return async (app) => {
    const handle =
      <T>(schema: z.ZodType<T> | null, run: (c: ReturnType<typeof callerOf>, body: T, id: string) => Promise<unknown>, opts: { status?: number } = {}) =>
      async (req: FastifyRequest, reply: FastifyReply) => {
        const rawId = (req.params as { id?: string }).id
        let id = ''
        if (rawId !== undefined) {
          const p = uuid.safeParse(rawId)
          if (!p.success) return fail(req, reply, new credentials.CredentialError(404, 'credential_not_found'))
          id = p.data
        }
        let body = undefined as T
        if (schema) {
          const parsed = schema.safeParse(req.method === 'GET' ? (req.query ?? {}) : (req.body ?? {}))
          if (!parsed.success) return fail(req, reply, new credentials.CredentialError(400, 'invalid_body'))
          body = parsed.data
        }
        try {
          return reply.status(opts.status ?? 200).send(await run(callerOf(req), body, id))
        } catch (e) {
          return fail(req, reply, e)
        }
      }

    app.get('/', handle(listQuery, (c, q) => credentials.listCredentials(deps, c, q)))
    app.get('/authority', handle(authorityQuery, (c, q) => credentials.myAuthority(deps, c, q.premisesId)))
    app.get('/:id', handle(null, (c, _b, id) => credentials.getCredential(deps, c, id)))
    app.post('/', handle(newCredential, (c, b) => credentials.recordCredential(deps, c, b), { status: 201 }))
    app.patch('/:id', handle(credentialChange, (c, b, id) => credentials.updateCredential(deps, c, id, b)))
    app.post('/:id/verify', handle(seenCredential, (c, b, id) => credentials.verifyCredential(deps, c, id, b)))
    app.post('/:id/suspend', handle(suspension, (c, b, id) => credentials.suspendCredential(deps, c, id, b.reason)))

    app.get('/:id/evidence', async (req, reply) => {
      const p = uuid.safeParse((req.params as { id: string }).id)
      if (!p.success) return fail(req, reply, new credentials.CredentialError(404, 'credential_not_found'))
      try {
        const file = await credentials.credentialEvidence(deps, callerOf(req), p.data)
        const ext = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' }[file.contentType]
        return reply
          .header('content-type', file.contentType)
          .header('x-content-type-options', 'nosniff')
          .header('cache-control', 'no-store')
          .header('content-disposition', `attachment; filename="evidence.${ext}"`)
          .header('content-security-policy', "default-src 'none'; sandbox")
          .send(file.bytes)
      } catch (e) {
        return fail(req, reply, e)
      }
    })

    // Evidence upload: the raw file is the body (PDF, JPEG or PNG; at most 10 MB).
    registerUploadRoute(app, '/evidence', deps.identity, fail, async (req, reply, type, bytes) =>
      reply.status(201).send(await uploadEvidence(deps, callerOf(req), 'Credential evidence', type, bytes)),
    )
  }
}
