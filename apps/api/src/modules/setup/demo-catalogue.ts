/**
 * Seeds one FICTIONAL demo product with a full pack hierarchy (Phase 2 Step 2.1): "Demo Paracetamol 500 mg
 * tablets", Tablet / Strip of 10 / Box of 10 strips, no GTIN, labelled demo and left in Draft. It is not a
 * medicine record: the catalogue steward has not reviewed it (ADR 0012, CLAUDE.md working rules).
 *
 * Runs as the database owner, because only the owner may set the demo label (migration 0019), and records
 * the creation in the organization's audit chain under the Owner's name with correlation id
 * `setup:seed-demo-catalogue`. Running it again changes nothing.
 */
import type { Sql } from '@hola/db'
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

export async function seedDemoCatalogue(owner: Sql, input: { loginCode: string }): Promise<{ productId: string; created: boolean }> {
  const [org] = await owner`select id from organizations where login_code = ${input.loginCode}`
  if (!org) throw new SetupError(`No organization has the login code "${input.loginCode}"`)
  const organizationId = org.id as string
  return withTenant(owner, organizationId, async (t) => {
    await t`select pg_advisory_xact_lock(hashtextextended(${'demo-catalogue:' + organizationId}::text, 0::bigint))`
    const [existing] = await t`select id from master_products where organization_id = ${organizationId} and demo and generic_name = ${DEMO_PRODUCT.genericName}`
    if (existing) return { productId: existing.id as string, created: false }
    const [ownerUser] = await t`
      select u.id from users u join role_assignments ra on ra.user_id = u.id and ra.role = 'Owner'
        and ra.effective_from <= app_business_day() and (ra.effective_to is null or ra.effective_to >= app_business_day())
      where u.organization_id = ${organizationId} and u.status = 'Active' order by ra.effective_from, u.id limit 1`
    if (!ownerUser) throw new SetupError('The organization has no active Owner yet: run create-owner first')
    const p = DEMO_PRODUCT
    const [r] = await t`
      insert into master_products (organization_id, generic_name, strength, dosage_form, route, category, storage, base_unit, created_by, demo)
      values (${organizationId}, ${p.genericName}, ${p.strength}, ${p.dosageForm}, ${p.route}, ${p.category}, ${p.storage}, ${p.baseUnit}, ${ownerUser.id}, true)
      returning id, product_number`
    const number = String(r!.product_number).padStart(6, '0')
    for (const k of p.packs) {
      await t`insert into product_packs (organization_id, product_id, code, label, factor, internal_code)
        values (${organizationId}, ${r!.id}, ${k.code}, ${k.label}, ${k.factor}, ${`P${number}-${k.code}`})`
    }
    await appendAudit(t, organizationId, {
      actorUserId: ownerUser.id as string,
      actorRole: 'Owner',
      correlationId: DEMO_CATALOGUE_CORRELATION_ID,
      action: 'catalogue.product_created',
      entityType: 'master_product',
      entityId: r!.id as string,
      reason: 'Fictional demo product (seed)',
      after: { ...p, demo: true, lifecycle: 'Draft', productNumber: Number(r!.product_number) },
    })
    return { productId: r!.id as string, created: true }
  })
}
