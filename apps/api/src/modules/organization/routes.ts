import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { errorMessage, LOCATION_KINDS, PREMISES_CATEGORIES, preferredLang } from '@hola/domain'
import type { Sql as DbSql } from '@hola/db'
import { callerOf } from '../identity/caller.ts'
import * as org from './service.ts'

/** Error in the caller's language (Accept-Language: sw → Kiswahili, otherwise English). */
function fail(req: FastifyRequest, reply: FastifyReply, e: unknown) {
  if (!(e instanceof org.OrgError)) throw e
  const lang = preferredLang(req.headers['accept-language'])
  return reply.status(e.status).send({ error: { code: e.code, message: errorMessage(e.code, lang) } })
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

const idParam = (req: FastifyRequest) => uuid.safeParse((req.params as { id?: string }).id)

/** Routes under /v1/organization; registered behind the identity caller hook (signed in, MFA where required). */
export function organizationRoutes(sql: DbSql): FastifyPluginAsync {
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
  }
}
