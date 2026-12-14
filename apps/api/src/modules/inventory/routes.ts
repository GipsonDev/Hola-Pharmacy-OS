import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { errorMessage, preferredLang } from '@hola/domain'
import { isCalendarDay } from '@hola/rules'
import { callerOf } from '../identity/caller.ts'
import { batchDetail, changeBatchStatus, createBatch } from './batches.ts'
import { approveCount, cancelCount, getCount, listCounts, openCount, recordCountLine, rejectCount, submitCount } from './counts.ts'
import { InventoryError, postStock, reverseStock, type InventoryDeps } from './posting.ts'
import { premisesInventory } from './stock.ts'

/**
 * Routes under /v1/inventory (Phase 2 Step 2.5 PR A): batches, stock documents and what a premises holds.
 * Registered behind the identity caller hook (signed in, MFA where required). Every stock change goes through the
 * posting service (the only path to the ledger). Receipts (Phase 3) and sales (Phase 4) get their own routes.
 */

function fail(req: FastifyRequest, reply: FastifyReply, e: unknown) {
  if (!(e instanceof InventoryError)) throw e
  const lang = preferredLang(req.headers['accept-language'])
  return reply.status(e.status).send({ error: { code: e.code, message: errorMessage(e.code, lang), ...(e.line ? { line: e.line } : {}) } })
}

const uuid = z.string().uuid()
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => isCalendarDay(s))
const status = z.enum(['Available', 'Quarantined', 'Suspended', 'Recalled', 'Damaged'])
const newBatch = z.object({ productId: uuid, batchNumber: z.string().max(60), expiry: day }).strict()
const statusChange = z
  .object({ idempotencyKey: z.string().min(1).max(200), from: status, to: status, reason: z.string().max(400), reference: z.string().max(100).nullable().optional() })
  .strict()
// The document itself is checked strictly by the posting service; here only its envelope and kind.
const POSTABLE_HERE = new Set(['opening_stock', 'adjustment', 'quarantine', 'release'])
const posting = z.object({ idempotencyKey: z.string().min(1).max(200), documentId: z.string().min(1).max(200), document: z.object({ kind: z.string() }).passthrough() }).strict()
const reversal = z.object({ idempotencyKey: z.string().min(1).max(200), reason: z.string().max(400) }).strict()
const newCount = z.object({ idempotencyKey: z.string().min(1).max(200), locationId: uuid }).strict()
// Any number gets through so the service can say why 1.5 or -1 is refused (countedQuantityProblem).
const countLine = z.object({ batchId: uuid, countedQty: z.number() }).strict()
const decision = z.object({ reason: z.string().trim().min(3).max(200) }).strict()
const empty = z.object({}).strict()
// A reason is required by the database when the count has a variance.
const approval = z.object({ reason: z.string().max(400).nullable().optional() }).strict()

export function inventoryRoutes(deps: InventoryDeps): FastifyPluginAsync {
  return async (app) => {
    const handle =
      <T>(schema: z.ZodType<T> | null, run: (c: ReturnType<typeof callerOf>, body: T, id: string) => Promise<{ status?: number; body: unknown } | unknown>, notFound = 'not_found') =>
      async (req: FastifyRequest, reply: FastifyReply) => {
        const raw = (req.params as { id?: string }).id
        let id = ''
        if (raw !== undefined) {
          const p = uuid.safeParse(raw)
          if (!p.success) return fail(req, reply, new InventoryError(404, notFound))
          id = p.data
        }
        let body = undefined as T
        if (schema) {
          const parsed = schema.safeParse(req.body ?? {})
          if (!parsed.success) return fail(req, reply, new InventoryError(400, 'invalid_body'))
          body = parsed.data
        }
        try {
          const out = await run(callerOf(req), body, id)
          if (out && typeof out === 'object' && 'status' in out && 'body' in out) return reply.status((out as { status: number }).status).send((out as { body: unknown }).body)
          return reply.send(out)
        } catch (e) {
          return fail(req, reply, e)
        }
      }

    app.post(
      '/batches',
      handle(newBatch, async (c, b) => {
        const r = await createBatch(deps, c, b)
        return { status: r.created ? 201 : 200, body: r }
      }),
    )
    app.get('/batches/:id', handle(null, (c, _b, id) => batchDetail(deps, c, id), 'batch_not_found'))
    app.post('/batches/:id/status', handle(statusChange, (c, b, id) => changeBatchStatus(deps, c, id, b), 'batch_not_found'))
    app.get('/premises/:id', handle(null, (c, _b, id) => premisesInventory(deps, c, id), 'premises_not_found'))
    app.post(
      '/postings',
      handle(posting, (c, b) => {
        if (!POSTABLE_HERE.has(b.document.kind)) throw new InventoryError(400, 'posting_kind_not_allowed')
        return postStock(deps, c, b as never)
      }),
    )
    app.post('/postings/:id/reverse', handle(reversal, (c, b, id) => reverseStock(deps, c, { ...b, postingId: id }), 'posting_not_found'))

    // Stock counts (Step 2.5 PR B).
    app.post(
      '/counts',
      handle(newCount, async (c, b) => {
        const r = await openCount(deps, c, b)
        return { status: r.replayed ? 200 : 201, body: r.count }
      }),
    )
    app.get('/counts/:id', handle(null, (c, _b, id) => getCount(deps, c, id), 'count_not_found'))
    app.get('/premises/:id/counts', handle(null, (c, _b, id) => listCounts(deps, c, id), 'premises_not_found'))
    app.post('/counts/:id/lines', handle(countLine, (c, b, id) => recordCountLine(deps, c, id, b), 'count_not_found'))
    app.post('/counts/:id/submit', handle(empty, (c, _b, id) => submitCount(deps, c, id), 'count_not_found'))
    app.post('/counts/:id/approve', handle(approval, (c, b, id) => approveCount(deps, c, id, b), 'count_not_found'))
    app.post('/counts/:id/reject', handle(decision, (c, b, id) => rejectCount(deps, c, id, b), 'count_not_found'))
    app.post('/counts/:id/cancel', handle(decision, (c, b, id) => cancelCount(deps, c, id, b), 'count_not_found'))
  }
}
