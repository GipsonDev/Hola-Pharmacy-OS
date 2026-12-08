import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { APP_ROLES, errorMessage, preferredLang } from '@hola/domain'
import { callerOf } from '../identity/caller.ts'
import * as people from './service.ts'

/** Error in the caller's language (Accept-Language: sw → Kiswahili, otherwise English). */
function fail(req: FastifyRequest, reply: FastifyReply, e: unknown) {
  if (!(e instanceof people.PeopleError)) throw e
  const lang = preferredLang(req.headers['accept-language'])
  return reply.status(e.status).send({ error: { ...e.detail, code: e.code, message: errorMessage(e.code, lang) } })
}

const uuid = z.string().uuid()
const isCalendarDay = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && d.getUTCFullYear() >= 1900
}
const dayString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDay)
const text = (max: number) => z.string().trim().min(1).max(max)
const email = z.string().trim().toLowerCase().email().max(254)
const reason = z.string().trim().min(3).max(200)

// .strict(): unknown fields (organizationId, status, createdAt…) are refused, not ignored.
const newUser = z
  .object({
    fullName: text(120),
    email: email.nullable().optional(),
    staffNumber: z.string().min(3).max(30),
    password: z.string().min(1).max(200),
    role: z.enum(APP_ROLES),
    premisesId: uuid.nullable().default(null),
    effectiveFrom: dayString.optional(),
  })
  .strict()
const userChange = z.object({ fullName: text(120).optional(), email: email.nullable().optional() }).strict()
const statusChange = z.object({ reason }).strict()
const newLogin = z.object({ staffNumber: z.string().min(3).max(30), password: z.string().min(1).max(200) }).strict()
const newAssignment = z
  .object({ role: z.enum(APP_ROLES), premisesId: uuid.nullable().default(null), effectiveFrom: dayString.optional(), effectiveTo: dayString.nullable().optional() })
  .strict()
const endAssignment = z.object({ lastDay: dayString.optional(), reason }).strict()

/** Routes under /v1/people; registered behind the identity caller hook (signed in, MFA where required). */
export function peopleRoutes(deps: people.PeopleDeps): FastifyPluginAsync {
  return async (app) => {
    const handle =
      <T>(schema: z.ZodType<T> | null, run: (c: ReturnType<typeof callerOf>, body: T, id: string) => Promise<unknown>, opts: { status?: number; notFound?: string } = {}) =>
      async (req: FastifyRequest, reply: FastifyReply) => {
        const rawId = (req.params as { id?: string }).id
        let id = ''
        if (rawId !== undefined) {
          const p = uuid.safeParse(rawId)
          if (!p.success) return fail(req, reply, new people.PeopleError(404, opts.notFound ?? 'user_not_found'))
          id = p.data
        }
        let body = undefined as T
        if (schema) {
          const parsed = schema.safeParse(req.body ?? {})
          if (!parsed.success) return fail(req, reply, new people.PeopleError(400, 'invalid_body'))
          body = parsed.data
        }
        try {
          return reply.status(opts.status ?? 200).send(await run(callerOf(req), body, id))
        } catch (e) {
          return fail(req, reply, e)
        }
      }

    app.get('/users', handle(null, (c) => people.listUsers(deps, c)))
    app.get('/users/:id', handle(null, (c, _b, id) => people.getUser(deps, c, id)))
    app.post('/users', handle(newUser, (c, b) => people.createUser(deps, c, b), { status: 201 }))
    app.patch('/users/:id', handle(userChange, (c, b, id) => people.updateUser(deps, c, id, b)))
    app.post('/users/:id/suspend', handle(statusChange, (c, b, id) => people.setUserStatus(deps, c, id, 'Suspended', b.reason)))
    app.post('/users/:id/reactivate', handle(statusChange, (c, b, id) => people.setUserStatus(deps, c, id, 'Active', b.reason)))
    app.post('/users/:id/login', handle(newLogin, (c, b, id) => people.createLogin(deps, c, id, b), { status: 201 }))
    app.post('/users/:id/roles', handle(newAssignment, (c, b, id) => people.assignRole(deps, c, id, b), { status: 201 }))
    app.post('/role-assignments/:id/end', handle(endAssignment, (c, b, id) => people.endRole(deps, c, id, b), { notFound: 'not_found' }))
  }
}
