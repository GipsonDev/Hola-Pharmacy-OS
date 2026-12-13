import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { errorMessage, preferredLang, PREMISES_CATEGORIES, PRODUCT_CATEGORIES, PRODUCT_LIFECYCLES, RULE_VERSION_STATUSES, TAX_CODES } from '@hola/domain'
import { isCalendarDay, PACK_CODE_PATTERN } from '@hola/rules'
import { callerOf } from '../identity/caller.ts'
import * as pricing from './pricing.ts'
import * as rules from './rule-versions.ts'
import * as catalogue from './service.ts'

/** Error in the caller's language (Accept-Language: sw → Kiswahili, otherwise English). */
function fail(req: FastifyRequest, reply: FastifyReply, e: unknown) {
  if (!(e instanceof catalogue.CatalogueError)) throw e
  const lang = preferredLang(req.headers['accept-language'])
  return reply.status(e.status).send({ error: { code: e.code, message: errorMessage(e.code, lang) } })
}

const uuid = z.string().uuid()
const text = (max: number) => z.string().trim().min(1).max(max)
const optionalText = (max: number) => text(max).nullable().optional()
// Any number gets through here so the service can say exactly why 0 or 2.5 is refused (packProblems,
// pack_factor_invalid): a fraction never reaches the integer column, which would round it (AC-09).
const factor = z.number().finite().max(1_000_000)
// Kept exactly as supplied: no trimming. The check digit is checked by the service (gtinProblem).
const gtin = z.string().max(14)
const packCode = z.string().regex(PACK_CODE_PATTERN)

const details = {
  genericName: text(120),
  brandName: optionalText(120),
  strength: optionalText(60),
  dosageForm: optionalText(60),
  route: optionalText(60),
  manufacturer: optionalText(120),
  registrationReference: optionalText(60),
  category: z.enum(PRODUCT_CATEGORIES),
  storage: optionalText(120),
  baseUnit: text(30),
}
const newPack = z.object({ code: packCode, label: text(60), factor, gtin: gtin.nullable().optional() }).strict()
// .strict(): unknown fields (lifecycle, demo, organizationId, internalCode…) are refused, not ignored.
const newProduct = z.object({ ...details, packs: z.array(newPack).min(1).max(8) }).strict()
const productChange = z.object(details).partial().strict()
const packChange = z.object({ label: text(60).optional(), gtin: gtin.nullable().optional(), factor: factor.optional() }).strict()
const retirement = z.object({ reason: z.string().trim().min(3).max(200) }).strict()
const move = z.object({ to: z.enum(PRODUCT_LIFECYCLES), revision: z.number().int().positive(), reason: z.string().trim().max(200).nullable().optional() }).strict()
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => isCalendarDay(s))
const ruleContent = {
  permittedCategories: z.array(z.enum(PREMISES_CATEGORIES)).max(PREMISES_CATEGORIES.length),
  prescriptionRequired: z.boolean(),
  controlled: z.boolean(),
  sourceReference: z.string().trim().max(200),
  sourceAuthority: z.string().trim().min(1).max(120).nullable(),
  sourceCheckedOn: day.nullable(),
  effectiveFrom: day,
  effectiveTo: day.nullable(),
}
const newRuleVersion = z.object(ruleContent).strict()
const ruleVersionChange = z.object({ ...ruleContent, revision: z.number().int().positive() }).partial().required({ revision: true }).strict()
const ruleMove = z.object({ to: z.enum(RULE_VERSION_STATUSES), revision: z.number().int().positive(), reason: z.string().trim().max(200).nullable().optional() }).strict()
const eligibilityQuery = z.object({ productId: uuid, premisesId: uuid }).strict()

// Step 2.3. Any number gets through so the service can say why 2.5 or 0 is refused (priceProblems); a
// fraction never reaches the bigint column, which would round it.
const level = z.number().finite().nullable()
const levels = { minQty: level, reorderPoint: level, maxQty: level }
const newAssortment = z.object({ productId: uuid, minQty: level.optional().default(null), reorderPoint: level.optional().default(null), maxQty: level.optional().default(null) }).strict()
const assortmentChange = z.object({ active: z.boolean(), ...levels, revision: z.number().int().positive() }).partial().required({ revision: true }).strict()
const newPrice = z
  .object({
    packId: uuid,
    premisesId: uuid.nullable(),
    priceTzs: z.number().finite().nullable(),
    followsOrganization: z.boolean().optional().default(false),
    effectiveFrom: day,
    reason: z.string().trim().max(200).nullable().optional(),
  })
  .strict()
// The pharmacist confirms the attestation (pricing.RANGE_ATTESTATION) with every authorization (compliance review of PR C).
const rangeAuthorization = z.object({ revision: z.number().int().positive(), attested: z.literal(true) }).strict()
const rangeWithReason = z.object({ revision: z.number().int().positive(), reason: z.string().trim().min(3).max(200) }).strict()
const taxChange = z.object({ taxCode: z.enum(TAX_CODES), confirmed: z.boolean(), revision: z.number().int().positive() }).strict()

const listQuery = z.object({ q: z.string().max(60).optional(), lifecycle: z.enum(PRODUCT_LIFECYCLES).optional() }).strict()

/** Routes under /v1/catalogue; registered behind the identity caller hook (signed in, MFA where required). */
export function catalogueRoutes(deps: catalogue.CatalogueDeps): FastifyPluginAsync {
  return async (app) => {
    const handle =
      <T>(
        schema: z.ZodType<T> | null,
        run: (c: ReturnType<typeof callerOf>, body: T, p: { id: string; packId: string; versionId: string; premisesId: string; entryId: string; productId: string }) => Promise<unknown>,
        opts: { status?: number } = {},
      ) =>
      async (req: FastifyRequest, reply: FastifyReply) => {
        const raw = req.params as Partial<Record<'id' | 'packId' | 'versionId' | 'premisesId' | 'entryId' | 'productId', string>>
        const ids = { id: '', packId: '', versionId: '', premisesId: '', entryId: '', productId: '' }
        for (const [k, code] of [
          ['id', 'product_not_found'],
          ['packId', 'pack_not_found'],
          ['versionId', 'rule_version_not_found'],
          ['premisesId', 'premises_not_found'],
          ['entryId', 'price_entry_not_found'],
          ['productId', 'assortment_not_found'],
        ] as const) {
          if (raw[k] === undefined) continue
          const p = uuid.safeParse(raw[k])
          if (!p.success) return fail(req, reply, new catalogue.CatalogueError(404, code))
          ids[k] = p.data
        }
        let body = undefined as T
        if (schema) {
          const parsed = schema.safeParse(req.method === 'GET' ? (req.query ?? {}) : (req.body ?? {}))
          if (!parsed.success) return fail(req, reply, new catalogue.CatalogueError(400, 'invalid_body'))
          body = parsed.data
        }
        try {
          return reply.status(opts.status ?? 200).send(await run(callerOf(req), body, ids))
        } catch (e) {
          return fail(req, reply, e)
        }
      }

    app.get('/rights', handle(null, (c) => catalogue.myCatalogueRights(deps, c)))
    app.get('/products', handle(listQuery, (c, q) => catalogue.listProducts(deps, c, q)))
    app.get('/products/:id', handle(null, (c, _b, p) => catalogue.getProduct(deps, c, p.id)))
    app.post('/products', handle(newProduct, (c, b) => catalogue.createProduct(deps, c, b), { status: 201 }))
    app.patch('/products/:id', handle(productChange, (c, b, p) => catalogue.updateProduct(deps, c, p.id, b)))
    app.post('/products/:id/packs', handle(newPack, (c, b, p) => catalogue.addPack(deps, c, p.id, b), { status: 201 }))
    app.patch('/products/:id/packs/:packId', handle(packChange, (c, b, p) => catalogue.updatePack(deps, c, p.id, p.packId, b)))
    app.post('/products/:id/packs/:packId/retire', handle(retirement, (c, b, p) => catalogue.retirePack(deps, c, p.id, p.packId, b.reason)))
    app.post('/products/:id/lifecycle', handle(move, (c, b, p) => catalogue.moveProduct(deps, c, p.id, b)))
    // Regulatory rule versions (Step 2.2) and whether a product may be sold at a premises now.
    app.get('/products/:id/rule-versions', handle(null, (c, _b, p) => rules.listRuleVersions(deps, c, p.id)))
    app.post('/products/:id/rule-versions', handle(newRuleVersion, (c, b, p) => rules.createRuleVersion(deps, c, p.id, b), { status: 201 }))
    app.patch('/products/:id/rule-versions/:versionId', handle(ruleVersionChange, (c, b, p) => rules.updateRuleVersion(deps, c, p.id, p.versionId, b)))
    app.post('/products/:id/rule-versions/:versionId/status', handle(ruleMove, (c, b, p) => rules.moveRuleVersion(deps, c, p.id, p.versionId, b)))
    app.get('/eligibility', handle(eligibilityQuery, (c, q) => rules.eligibilityNow(deps, c, q.productId, q.premisesId)))
    // Tax codes, premises assortment and prices (Step 2.3).
    app.post('/products/:id/tax-code', handle(taxChange, (c, b, p) => pricing.setTaxCode(deps, c, p.id, b)))
    app.get('/products/:id/prices', handle(null, (c, _b, p) => pricing.listPrices(deps, c, p.id)))
    app.post('/products/:id/prices', handle(newPrice, (c, b, p) => pricing.addPrice(deps, c, p.id, b), { status: 201 }))
    app.post('/products/:id/prices/:entryId/cancel', handle(null, (c, _b, p) => pricing.cancelPrice(deps, c, p.id, p.entryId)))
    app.get('/premises/:premisesId/assortment', handle(null, (c, _b, p) => pricing.listAssortment(deps, c, p.premisesId)))
    app.post('/premises/:premisesId/assortment', handle(newAssortment, (c, b, p) => pricing.addToAssortment(deps, c, p.premisesId, b), { status: 201 }))
    app.patch('/premises/:premisesId/assortment/:productId', handle(assortmentChange, (c, b, p) => pricing.updateAssortment(deps, c, p.premisesId, p.productId, b)))
    // A prescription or controlled medicine in a range: the pharmacist in charge there authorizes, withdraws an
    // authorization, or declines one awaiting it (Step 2.3 PR C, V2.1 §17, AC-31).
    app.post('/premises/:premisesId/assortment/:productId/authorize', handle(rangeAuthorization, (c, b, p) => pricing.authorizeInRange(deps, c, p.premisesId, p.productId, b)))
    app.post('/premises/:premisesId/assortment/:productId/withdraw', handle(rangeWithReason, (c, b, p) => pricing.withdrawInRange(deps, c, p.premisesId, p.productId, b)))
    app.post('/premises/:premisesId/assortment/:productId/decline', handle(rangeWithReason, (c, b, p) => pricing.declineInRange(deps, c, p.premisesId, p.productId, b)))
  }
}
