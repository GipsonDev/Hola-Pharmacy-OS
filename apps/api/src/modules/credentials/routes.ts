import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import rateLimit from '@fastify/rate-limit'
import { z } from 'zod'
import { CREDENTIAL_DESIGNATIONS, errorMessage, preferredLang } from '@hola/domain'
import { callerOf } from '../identity/caller.ts'
import type { Identity } from '../identity/routes.ts'
import { DocumentError, MAX_DOCUMENT_BYTES, uploadEvidence } from '../documents/service.ts'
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
    app.register(async (scope) => {
      // In order, BEFORE the body is read: the rate limit (an onRequest hook), then origin and session
      // (database lookups) in preParsing, which runs after every onRequest hook and before the body is
      // parsed. So an anonymous client can neither make the API buffer 10 MB nor flood session lookups.
      // (The scope's preHandler hooks run origin and session again, after parsing.)
      // global: false and the limit on the route itself: the plugin is not encapsulated, so a global
      // limit would land on the whole credentials plugin. Route-level onRequest still runs before preParsing.
      await scope.register(rateLimit, { global: false })
      scope.addHook('preParsing', async (req, reply, payload) => {
        await deps.identity.originGuard.call(scope, req, reply)
        if (!reply.sent) await deps.identity.authenticate.call(scope, req, reply)
        return payload
      })
      scope.removeAllContentTypeParsers()
      scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX_DOCUMENT_BYTES }, (_req, body, done) => done(null, body))
      scope.setErrorHandler((error, req, reply) => {
        const e = error as { statusCode?: number; code?: string }
        if (e.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return fail(req, reply, new DocumentError(413, 'document_too_large'))
        if (e.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || e.code === 'FST_ERR_CTP_EMPTY_TYPE') return fail(req, reply, new DocumentError(415, 'unsupported_document_type'))
        throw error
      })
      scope.post('/evidence', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
        const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
        const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
        try {
          return reply.status(201).send(await uploadEvidence(deps, callerOf(req), type, bytes))
        } catch (e) {
          return fail(req, reply, e)
        }
      })
    })
  }
}
