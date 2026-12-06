/**
 * A raw-body upload route (the file is the request body: PDF, JPEG or PNG, at most 10 MB), shared by the
 * credentials and premises modules. In order, BEFORE the body is read: the rate limit (a route-level
 * onRequest hook), then origin and session (database lookups) in preParsing, which runs after every
 * onRequest hook and before the body is parsed. So an anonymous client can neither make the API buffer
 * 10 MB nor flood session lookups. (The parent scope's preHandler hooks run origin and session again.)
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import rateLimit from '@fastify/rate-limit'
import type { Identity } from '../identity/routes.ts'
import { DocumentError, MAX_DOCUMENT_BYTES } from './service.ts'

export type UploadHandler = (req: FastifyRequest, reply: FastifyReply, declaredType: string, bytes: Buffer) => Promise<unknown>

export function registerUploadRoute(
  app: FastifyInstance,
  path: string,
  identity: Pick<Identity, 'authenticate' | 'originGuard'>,
  fail: (req: FastifyRequest, reply: FastifyReply, e: unknown) => unknown,
  handler: UploadHandler,
): void {
  app.register(async (scope) => {
    // global: false and the limit on the route itself: the plugin is not encapsulated, so a global
    // limit would land on the parent plugin's routes too.
    await scope.register(rateLimit, { global: false })
    scope.addHook('preParsing', async (req, reply, payload) => {
      await identity.originGuard.call(scope, req, reply)
      if (!reply.sent) await identity.authenticate.call(scope, req, reply)
      return payload
    })
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX_DOCUMENT_BYTES }, (_req, body, done) => done(null, body))
    scope.setErrorHandler((error, req, reply) => {
      const e = error as { code?: string }
      if (e.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return fail(req, reply, new DocumentError(413, 'document_too_large'))
      if (e.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || e.code === 'FST_ERR_CTP_EMPTY_TYPE')
        return fail(req, reply, new DocumentError(415, 'unsupported_document_type'))
      throw error
    })
    scope.post(path, { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
      const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
      try {
        return await handler(req, reply, type, bytes)
      } catch (e) {
        return fail(req, reply, e)
      }
    })
  })
}
