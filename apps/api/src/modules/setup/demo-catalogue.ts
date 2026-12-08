/**
 * Seeds one FICTIONAL demo product with a full pack hierarchy (Phase 2 Step 2.1): "Demo Paracetamol 500 mg
 * tablets", Tablet / Strip of 10 / Box of 10 strips, no GTIN, labelled demo and left in Draft. It is not a
 * medicine record: the catalogue steward has not reviewed it (ADR 0012, CLAUDE.md working rules).
 *
 * Runs as the database owner, because only the owner may set the demo label (migration 0019), and records
 * the creation in the organization's audit chain under the Owner's name with correlation id
 * `setup:seed-demo-catalogue`. Running it again changes nothing.
 *
 * Step 2.2: the product also gets one rule version, submitted for review and labelled "Fictional demo —
 * pharmacist to confirm". A demo product's version is never approved (migration 0020), so the demo product
 * is never sold. A product seeded before Step 2.2 gets its version on the next run.
 *
 * Step 2.3: every premises stocks the demo product, and each pack gets a fictional organization price. It is
 * still never sold: it is a demo product whose rule version is never approved.
 */
import type { Sql, TransactionSql } from '@hola/db'
import { withTenant } from '@hola/db'
import { appendAudit } from '../audit/service.ts'
import { SetupError } from './first-owner.ts'

export const DEMO_CATALOGUE_CORRELATION_ID = 'setup:seed-demo-catalogue'
export const DEMO_PRODUCT = {
  genericName: 'Demo Paracetamol (fictional demo, pharmacist to confirm)',
  strength: '500 mg',
  dosageForm: 'Tablet',
  route: 'Oral',
  category: 'Medicine',
  storage: 'Store below 25 °C, dry (demo)',
  baseUnit: 'tablet',
  packs: [
    { code: 'TAB', label: 'Tablet', factor: 1 },
    { code: 'STRIP', label: 'Strip of 10 tablets', factor: 10 },
    { code: 'BOX', label: 'Box of 10 strips (100 tablets)', factor: 100 },
  ],
} as const
export const DEMO_RULE_VERSION = {
  permittedCategories: ['Retail Pharmacy', 'ADDO'],
  prescriptionRequired: false,
  controlled: false,
  sourceReference: 'Fictional demo — pharmacist to confirm',
  sourceAuthority: 'None: fictional demo data',
} as const

export type DemoSeedResult = { productId: string; created: boolean; ruleVersionCreated: boolean; assortmentAdded: number; pricesAdded: number }

/** Fictional organization prices per pack, whole TZS (demo only). */
export const DEMO_PRICES: Readonly<Record<string, number>> = { TAB: 100, STRIP: 900, BOX: 8000 }

export async function seedDemoCatalogue(owner: Sql, input: { loginCode: string }): Promise<DemoSeedResult> {
  const [org] = await owner`select id from organizations where login_code = ${input.loginCode}`
  if (!org) throw new SetupError(`No organization has the login code "${input.loginCode}"`)
  const organizationId = org.id as string
  return withTenant(owner, organizationId, async (t) => {
    await t`select pg_advisory_xact_lock(hashtextextended(${'demo-catalogue:' + organizationId}::text, 0::bigint))`
    const [existing] = await t`select id from master_products where organization_id = ${organizationId} and demo and generic_name = ${DEMO_PRODUCT.genericName}`
    const [ownerUser] = await t`
      select u.id from users u join role_assignments ra on ra.user_id = u.id and ra.role = 'Owner'
        and ra.effective_from <= app_business_day() and (ra.effective_to is null or ra.effective_to >= app_business_day())
      where u.organization_id = ${organizationId} and u.status = 'Active' order by ra.effective_from, u.id limit 1`
    if (!ownerUser) throw new SetupError('The organization has no active Owner yet: run create-owner first')
    const productId = existing ? (existing.id as string) : await createDemoProduct(t, organizationId, ownerUser.id as string)
    const ruleVersionCreated = await createDemoRuleVersion(t, organizationId, ownerUser.id as string, productId)
    const assortmentAdded = await stockDemoProduct(t, organizationId, ownerUser.id as string, productId)
    const pricesAdded = await priceDemoProduct(t, organizationId, ownerUser.id as string, productId)
    return { productId, created: !existing, ruleVersionCreated, assortmentAdded, pricesAdded }
  })
}

async function createDemoProduct(t: TransactionSql, organizationId: string, ownerId: string): Promise<string> {
    const p = DEMO_PRODUCT
    const [r] = await t`
      insert into master_products (organization_id, generic_name, strength, dosage_form, route, category, storage, base_unit, created_by, demo)
      values (${organizationId}, ${p.genericName}, ${p.strength}, ${p.dosageForm}, ${p.route}, ${p.category}, ${p.storage}, ${p.baseUnit}, ${ownerId}, true)
      returning id, product_number`
    const number = String(r!.product_number).padStart(6, '0')
    for (const k of p.packs) {
      await t`insert into product_packs (organization_id, product_id, code, label, factor, internal_code)
        values (${organizationId}, ${r!.id}, ${k.code}, ${k.label}, ${k.factor}, ${`P${number}-${k.code}`})`
    }
    await appendAudit(t, organizationId, {
      actorUserId: ownerId,
      actorRole: 'Owner',
      correlationId: DEMO_CATALOGUE_CORRELATION_ID,
      action: 'catalogue.product_created',
      entityType: 'master_product',
      entityId: r!.id as string,
      reason: 'Fictional demo product (seed)',
      after: { ...p, demo: true, lifecycle: 'Draft', productNumber: Number(r!.product_number) },
    })
    return r!.id as string
}

/** One demo rule version per demo product, submitted for review; nothing when it already has one. */
async function createDemoRuleVersion(t: TransactionSql, organizationId: string, ownerId: string, productId: string): Promise<boolean> {
  const [has] = await t`select 1 from regulatory_rule_versions where product_id = ${productId}`
  if (has) return false
  const v = DEMO_RULE_VERSION
  const [r] = await t`
    insert into regulatory_rule_versions (organization_id, product_id, permitted_categories, prescription_required, controlled,
      source_reference, source_authority, source_checked_on, effective_from, created_by)
    values (${organizationId}, ${productId}, ${v.permittedCategories as unknown as string[]}::premises_category[], ${v.prescriptionRequired},
      ${v.controlled}, ${v.sourceReference}, ${v.sourceAuthority}, app_business_day(), app_business_day(), ${ownerId})
    returning id`
  await t`update regulatory_rule_versions set status = 'Pending review', submitted_by = ${ownerId} where id = ${r!.id}`
  await appendAudit(t, organizationId, {
    actorUserId: ownerId,
    actorRole: 'Owner',
    correlationId: DEMO_CATALOGUE_CORRELATION_ID,
    action: 'catalogue.rule_version_submitted',
    entityType: 'regulatory_rule_version',
    entityId: r!.id as string,
    reason: 'Fictional demo rule version (seed)',
    after: { ...v, productId, status: 'Pending review', demo: true },
  })
  return true
}

const seedAudit = (t: TransactionSql, organizationId: string, ownerId: string, e: { action: string; entityType: string; entityId: string; premisesId?: string | null; after: unknown }) =>
  appendAudit(t, organizationId, { actorUserId: ownerId, actorRole: 'Owner', correlationId: DEMO_CATALOGUE_CORRELATION_ID, reason: 'Fictional demo data (seed)', ...e })

/** Adds the demo product to every premises that does not have it yet; returns how many. */
async function stockDemoProduct(t: TransactionSql, organizationId: string, ownerId: string, productId: string): Promise<number> {
  const missing = await t`select p.id from premises p where p.organization_id = ${organizationId}
    and not exists (select 1 from premises_assortments a where a.premises_id = p.id and a.product_id = ${productId}) order by p.code`
  for (const p of missing) {
    const [r] = await t`insert into premises_assortments (organization_id, premises_id, product_id, created_by)
      values (${organizationId}, ${p.id}, ${productId}, ${ownerId}) returning id`
    await seedAudit(t, organizationId, ownerId, { action: 'catalogue.assortment_added', entityType: 'premises_assortment', entityId: r!.id as string, premisesId: p.id as string, after: { productId, active: true, demo: true } })
  }
  return missing.length
}

/** Gives each demo pack without an organization price its fictional price, from today; returns how many. */
async function priceDemoProduct(t: TransactionSql, organizationId: string, ownerId: string, productId: string): Promise<number> {
  const packs = await t`select k.id, k.code from product_packs k where k.product_id = ${productId} and k.retired_on is null
    and not exists (select 1 from price_entries e where e.pack_id = k.id and e.premises_id is null)`
  let added = 0
  for (const k of packs) {
    const price = DEMO_PRICES[k.code as string]
    if (price === undefined) continue
    const [r] = await t`insert into price_entries (organization_id, pack_id, price_tzs, effective_from, reason, created_by)
      values (${organizationId}, ${k.id}, ${price}, app_business_day(), 'Fictional demo price (seed)', ${ownerId}) returning id`
    await seedAudit(t, organizationId, ownerId, { action: 'catalogue.price_set', entityType: 'price_entry', entityId: r!.id as string, after: { packId: k.id, priceTzs: price, demo: true } })
    added++
  }
  return added
}
