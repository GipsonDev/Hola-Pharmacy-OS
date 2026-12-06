import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { errorMessage, LOCATION_KINDS, OBLIGATION_KINDS, PREMISES_CATEGORIES, preferredLang } from '@hola/domain'
import type { Sql as DbSql } from '@hola/db'
import { callerOf } from '../identity/caller.ts'
import type { Identity } from '../identity/routes.ts'
import { DocumentError } from '../documents/service.ts'
import type { DocumentStore } from '../documents/store.ts'
import { registerUploadRoute } from '../documents/upload.ts'
import * as org from './service.ts'
import * as activation from './activation.ts'

/** Error in the caller's language (Accept-Language: sw → Kiswahili, otherwise English). */
function fail(req: FastifyRequest, reply: FastifyReply, e: unknown) {
  if (!(e instanceof org.OrgError) && !(e instanceof DocumentError)) throw e
  const lang = preferredLang(req.headers['accept-language'])
  const detail = e instanceof org.OrgError ? e.detail : undefined
  return reply.status(e.status).send({ error: { ...detail, code: e.code, message: errorMessage(e.code, lang) } })
}
const invalid = (req: FastifyRequest, reply: FastifyReply) => fail(req, reply, new org.OrgError(400, 'invalid_body'))

const uuid = z.string().uuid()
// A real calendar day: '2026-02-31' has the right shape but is not one (and Date would roll it into March).
// Years from 1900: Postgres has no year 0, which Date accepts.
const isCalendarDay = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && d.getUTCFullYear() >= 1900
}
const dateOrNull = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDay).nullable()
const text = (max: number) => z.string().trim().min(1).max(max)
const optText = (max: number) => z.string().trim().max(max).nullable()

// .strict(): fields like sellingEnabled, licenceStatus or organizationId are refused, not ignored.
const newLegalEntity = z.object({ legalName: text(200), tin: optText(40).optional() }).strict()
const legalEntityChange = z.object({ legalName: text(200).optional(), tin: optText(40).optional() }).strict()
const newPremises = z
  .object({
    legalEntityId: uuid,
    code: z.string().regex(/^[A-Za-z0-9-]{2,20}$/),
    name: text(120),
    category: z.enum(PREMISES_CATEGORIES),
    licenceNumber: optText(60).optional(),
    licenceExpiry: dateOrNull.optional(),
    picAssignment: optText(120).optional(),
    region: optText(80).optional(),
  })
  .strict()
const premisesChange = z
  .object({
    name: text(120).optional(),
    status: z.enum(['Active', 'Inactive']).optional(),
    licenceNumber: optText(60).optional(),
    licenceExpiry: dateOrNull.optional(),
    picAssignment: optText(120).optional(),
    region: optText(80).optional(),
  })
  .strict()
const newWarehouse = z.object({ legalEntityId: uuid, name: text(120) }).strict()
const warehouseChange = z.object({ name: text(120) }).strict()
const newLocation = z
  .object({ premisesId: uuid.optional(), warehouseId: uuid.optional(), name: text(80), kind: z.enum(LOCATION_KINDS), sellable: z.boolean().optional() })
  .strict()
  .refine((v) => (v.premisesId === undefined) !== (v.warehouseId === undefined), 'exactly one of premisesId, warehouseId')
const locationChange = z.object({ name: text(80).optional(), sellable: z.boolean().optional() }).strict()

// Activation (Step 1.6). Verifying names exactly what the verifier checked.
const seenLicence = z
  .object({
    licenceNumber: z.string().trim().min(1).max(60),
    licenceExpiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDay),
    evidenceDocumentId: uuid,
  })
  .strict()
const reason = z.object({ reason: z.string().trim().min(3).max(200) }).strict()
const picChoice = z.object({ userId: uuid }).strict()
const newObligation = z
  .object({ kind: z.enum(OBLIGATION_KINDS), title: text(160), dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDay) })
  .strict()
const completion = z.object({ note: z.string().trim().max(500).optional() }).strict()

const idParam = (req: FastifyRequest) => uuid.safeParse((req.params as { id?: string }).id)

/** For licence evidence (raw upload and download); without it those two routes are not served. */
export type OrganizationRouteExtras = { store: DocumentStore; identity: Pick<Identity, 'authenticate' | 'originGuard'> }

/** Routes under /v1/organization; registered behind the identity caller hook (signed in, MFA where required). */
export function organizationRoutes(sql: DbSql, extras?: OrganizationRouteExtras): FastifyPluginAsync {
  return async (app) => {
    const handle =
      <T>(schema: z.ZodType<T> | null, run: (req: FastifyRequest, body: T, id: string | undefined) => Promise<unknown>, opts: { id?: boolean; status?: number } = {}) =>
      async (req: FastifyRequest, reply: FastifyReply) => {
        let id: string | undefined
        if (opts.id) {
          const p = idParam(req)
          if (!p.success) return fail(req, reply, new org.OrgError(404, 'not_found'))
          id = p.data
        }
        let body = undefined as T
        if (schema) {
          const parsed = schema.safeParse(req.body ?? {})
          if (!parsed.success) return invalid(req, reply)
          body = parsed.data
        }
        try {
          const result = await run(req, body, id)
          return reply.status(opts.status ?? 200).send(result)
        } catch (e) {
          return fail(req, reply, e)
        }
      }

    app.get('/legal-entities', handle(null, (req) => org.listLegalEntities(sql, callerOf(req))))
    app.post('/legal-entities', handle(newLegalEntity, (req, b) => org.createLegalEntity(sql, callerOf(req), b), { status: 201 }))
    app.patch('/legal-entities/:id', handle(legalEntityChange, (req, b, id) => org.updateLegalEntity(sql, callerOf(req), id!, b), { id: true }))

    app.get('/premises', handle(null, (req) => org.listPremises(sql, callerOf(req))))
    app.get('/premises/:id', handle(null, (req, _b, id) => org.getPremises(sql, callerOf(req), id!), { id: true }))
    app.post('/premises', handle(newPremises, (req, b) => org.createPremises(sql, callerOf(req), b), { status: 201 }))
    app.patch('/premises/:id', handle(premisesChange, (req, b, id) => org.updatePremises(sql, callerOf(req), id!, b), { id: true }))
    app.get('/premises/:id/locations', handle(null, (req, _b, id) => org.listLocations(sql, callerOf(req), { premisesId: id! }), { id: true }))

    app.get('/warehouses', handle(null, (req) => org.listWarehouses(sql, callerOf(req))))
    app.post('/warehouses', handle(newWarehouse, (req, b) => org.createWarehouse(sql, callerOf(req), b), { status: 201 }))
    app.patch('/warehouses/:id', handle(warehouseChange, (req, b, id) => org.updateWarehouse(sql, callerOf(req), id!, b), { id: true }))
    app.get('/warehouses/:id/locations', handle(null, (req, _b, id) => org.listLocations(sql, callerOf(req), { warehouseId: id! }), { id: true }))

    app.post('/locations', handle(newLocation, (req, b) => org.createLocation(sql, callerOf(req), b), { status: 201 }))
    app.patch('/locations/:id', handle(locationChange, (req, b, id) => org.updateLocation(sql, callerOf(req), id!, b), { id: true }))

    // ---------------------------------------------------------------- activation (Step 1.6, AC-03)
    const lang = (req: FastifyRequest) => preferredLang(req.headers['accept-language'])
    app.get('/premises/:id/readiness', handle(null, (req, _b, id) => activation.readiness(sql, callerOf(req), id!, lang(req)), { id: true }))
    app.post('/premises/:id/licence/verify', handle(seenLicence, (req, b, id) => activation.verifyLicence(sql, callerOf(req), id!, b), { id: true }))
    app.post('/premises/:id/licence/suspend', handle(reason, (req, b, id) => activation.suspendLicence(sql, callerOf(req), id!, b.reason), { id: true }))
    app.post('/premises/:id/pic', handle(picChoice, (req, b, id) => activation.namePic(sql, callerOf(req), id!, b.userId), { id: true }))
    app.post('/premises/:id/selling/enable', handle(null, (req, _b, id) => activation.enableSelling(sql, callerOf(req), id!, lang(req)), { id: true }))
    app.post('/premises/:id/selling/disable', handle(reason, (req, b, id) => activation.disableSelling(sql, callerOf(req), id!, b.reason), { id: true }))
    app.get('/premises/:id/obligations', handle(null, (req, _b, id) => activation.complianceRegister(sql, callerOf(req), id!), { id: true }))
    app.post('/premises/:id/obligations', handle(newObligation, (req, b, id) => activation.addObligation(sql, callerOf(req), id!, b), { id: true, status: 201 }))
    app.post('/obligations/:id/complete', handle(completion, (req, b, id) => activation.completeObligation(sql, callerOf(req), id!, b), { id: true }))

    if (extras) {
      const deps = { sql, store: extras.store }
      app.get('/premises/:id/licence-evidence', async (req, reply) => {
        const p = idParam(req)
        if (!p.success) return fail(req, reply, new org.OrgError(404, 'not_found'))
        try {
          const file = await activation.licenceEvidence(deps, callerOf(req), p.data)
          const ext = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' }[file.contentType]
          return reply
            .header('content-type', file.contentType)
            .header('x-content-type-options', 'nosniff')
            .header('cache-control', 'no-store')
            .header('content-disposition', `attachment; filename="licence.${ext}"`)
            .header('content-security-policy', "default-src 'none'; sandbox")
            .send(file.bytes)
        } catch (e) {
          return fail(req, reply, e)
        }
      })
      // The raw file is the body (PDF, JPEG or PNG; at most 10 MB).
      registerUploadRoute(app, '/premises/:id/licence-evidence', extras.identity, fail, async (req, reply, type, bytes) => {
        const p = idParam(req)
        if (!p.success) throw new org.OrgError(404, 'not_found')
        return reply.status(201).send(await activation.attachLicenceEvidence(deps, callerOf(req), p.data, type, bytes))
      })
    }
  }
}
