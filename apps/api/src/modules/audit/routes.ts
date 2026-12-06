/**
 * The audit log under /v1/audit (spec §14.3, AC-27; Phase 1 Step 1.7, decided 6 Dec 2026, a/a/a/a).
 * Registered behind the identity caller hook (signed in, MFA where the role requires it). Who reads what
 * is a rule in packages/rules (auditScope, canManageAudit). Exporting, verifying and recording a
 * checkpoint are themselves audited.
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { errorMessage, preferredLang } from '@hola/domain'
import { withTenant, type Sql } from '@hola/db'
import { auditScope, canManageAudit } from '@hola/rules'
import { callerOf, type Caller } from '../identity/caller.ts'
import { actorOf, appendAudit, listAuditEvents, recordCheckpoint, verifyAuditChain, type AuditEventView, type AuditFilters } from './service.ts'

export class AuditError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(code)
  }
}

function fail(req: FastifyRequest, reply: FastifyReply, e: unknown) {
  if (!(e instanceof AuditError)) throw e
  const lang = preferredLang(req.headers['accept-language'])
  return reply.status(e.status).send({ error: { ...e.detail, code: e.code, message: errorMessage(e.code, lang) } })
}

const isCalendarDay = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && d.getUTCFullYear() >= 1900
}
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDay)
const word = z.string().trim().min(1).max(80)
const filters = z
  .object({
    actorUserId: z.string().uuid().optional(),
    premisesId: z.string().uuid().optional(),
    action: word.optional(),
    entityType: word.optional(),
    entityId: z.string().trim().min(1).max(100).optional(),
    from: day.optional(),
    to: day.optional(),
  })
  .strict()
const listQuery = filters.extend({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
})
// At most 10 000 rows per export; the x-audit-truncated header says when there were more.
const csvQuery = filters.extend({ limit: z.coerce.number().int().min(1).max(10_000).default(10_000) })

const CSV_COLUMNS: ReadonlyArray<keyof AuditEventView> = [
  'chainPosition',
  'occurredAt',
  'actorUserId',
  'actorRole',
  'premisesId',
  'terminalId',
  'action',
  'entityType',
  'entityId',
  'reason',
  'correlationId',
  'recordHash',
  'keyed',
]

/** One CSV cell: quoted; a leading = + - @ tab or CR is neutralised so a spreadsheet never runs it as a formula. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}

const scopeOf = (c: Caller) => {
  const scope = auditScope(c.access)
  if (!scope) throw new AuditError(403, 'not_permitted')
  return scope
}
const managed = (c: Caller) => {
  if (!canManageAudit(c.access)) throw new AuditError(403, 'not_permitted')
}

export function auditRoutes(sql: Sql): FastifyPluginAsync {
  return async (app) => {
    app.get('/events', async (req, reply) => {
      const q = listQuery.safeParse(req.query ?? {})
      if (!q.success) return fail(req, reply, new AuditError(400, 'invalid_body'))
      try {
        const c = callerOf(req)
        const scope = scopeOf(c)
        const { before, limit, ...f } = q.data
        const events = await withTenant(sql, c.organizationId, (t) => listAuditEvents(t, c.organizationId, scope, f as AuditFilters, { before, limit }))
        return { events, nextBefore: events.length === limit ? events[events.length - 1]!.chainPosition : null }
      } catch (e) {
        return fail(req, reply, e)
      }
    })

    // An export is a disclosure: an Owner or a System Administrator, and it is recorded with its filters.
    app.get('/events.csv', async (req, reply) => {
      const q = csvQuery.safeParse(req.query ?? {})
      if (!q.success) return fail(req, reply, new AuditError(400, 'invalid_body'))
      try {
        const c = callerOf(req)
        managed(c)
        const { limit, ...f } = q.data
        const events = await withTenant(sql, c.organizationId, async (t) => {
          const rows = await listAuditEvents(t, c.organizationId, { kind: 'organization' }, f as AuditFilters, { limit: limit + 1 })
          await appendAudit(t, c.organizationId, {
            ...actorOf(c),
            action: 'audit.exported',
            entityType: 'audit_log',
            entityId: c.organizationId,
            after: { filters: f, rows: Math.min(rows.length, limit) },
          })
          return rows
        })
        const truncated = events.length > limit
        const lines = [CSV_COLUMNS.join(','), ...events.slice(0, limit).map((e) => CSV_COLUMNS.map((k) => csvCell(e[k])).join(','))]
        return reply
          .header('content-type', 'text/csv; charset=utf-8')
          .header('content-disposition', 'attachment; filename="audit-log.csv"')
          .header('cache-control', 'no-store')
          .header('x-content-type-options', 'nosniff')
          .header('x-audit-truncated', truncated ? 'true' : 'false')
          .send(`${lines.join('\r\n')}\r\n`)
      } catch (e) {
        return fail(req, reply, e)
      }
    })

    // Walks the whole chain and records the result: a POST, so a link, prefetch or crawler never runs it
    // (and the origin guard applies).
    app.post('/verify', async (req, reply) => {
      try {
        const c = callerOf(req)
        managed(c)
        return await withTenant(sql, c.organizationId, async (t) => {
          const report = await verifyAuditChain(t, c.organizationId)
          await appendAudit(t, c.organizationId, {
            ...actorOf(c),
            action: 'audit.verified',
            entityType: 'audit_log',
            entityId: c.organizationId,
            after: report.ok ? { ok: true, length: report.length } : { ok: false, brokenAt: report.brokenAt, reason: report.reason },
          })
          return report
        })
      } catch (e) {
        return fail(req, reply, e)
      }
    })

    // Records the current head, after verifying the chain; a broken chain is not checkpointed (409).
    app.post('/checkpoints', async (req, reply) => {
      try {
        const c = callerOf(req)
        managed(c)
        const result = await withTenant(sql, c.organizationId, async (t) => {
          const r = await recordCheckpoint(t, c.organizationId, c.userId)
          if (!r.checkpoint) return r
          await appendAudit(t, c.organizationId, {
            ...actorOf(c),
            action: 'audit.checkpoint_recorded',
            entityType: 'audit_log',
            entityId: c.organizationId,
            after: r.checkpoint,
          })
          return r
        })
        if (!result.checkpoint) throw new AuditError(409, 'audit_chain_broken', { report: result.report })
        return reply.status(201).send({ checkpoint: result.checkpoint, report: result.report })
      } catch (e) {
        return fail(req, reply, e)
      }
    })
  }
}
