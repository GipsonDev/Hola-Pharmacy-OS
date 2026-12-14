/**
 * Drizzle table definitions for typed queries. They mirror ../migrations/*.sql,
 * which remain the source of truth: change the SQL first, then this file.
 */
import { pgTable, uuid, text, integer, bigint, boolean, date, timestamp, jsonb, primaryKey } from 'drizzle-orm/pg-core'

export const organizations = pgTable('organizations', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // 0002: staff logins are "<loginCode>.<staff number>"
  loginCode: text('login_code').unique(),
})

export const premises = pgTable('premises', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  legalEntityId: uuid('legal_entity_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  category: text('category').$type<'Wholesale Pharmacy' | 'Retail Pharmacy' | 'ADDO'>().notNull(),
  status: text('status').$type<'Active' | 'Inactive'>().notNull(),
  licenceStatus: text('licence_status')
    .$type<'Evidence required' | 'Pending verification' | 'Verified' | 'Expired / suspended'>()
    .notNull(),
  licenceNumber: text('licence_number'),
  licenceExpiry: date('licence_expiry'),
  picAssignment: text('pic_assignment'),
  sellingEnabled: boolean('selling_enabled').notNull(),
  region: text('region'),
  // 0014: activation (Step 1.6)
  picUserId: uuid('pic_user_id'),
  licenceEvidenceDocumentId: uuid('licence_evidence_document_id'),
  licenceVerifiedBy: uuid('licence_verified_by'),
  licenceVerifiedAt: timestamp('licence_verified_at', { withTimezone: true }),
  sellingChangedBy: uuid('selling_changed_by'),
  sellingChangedAt: timestamp('selling_changed_at', { withTimezone: true }),
})

// 0014: the Compliance Register (Step 1.6)
export const complianceObligations = pgTable('compliance_obligations', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  premisesId: uuid('premises_id').notNull(),
  kind: text('kind').$type<'Licence renewal' | 'Inspection' | 'Credential renewal' | 'Other'>().notNull(),
  title: text('title').notNull(),
  dueOn: date('due_on').notNull(),
  status: text('status').$type<'Open' | 'Done'>().notNull(),
  note: text('note'),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  completedBy: uuid('completed_by'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
})

export const stockLocations = pgTable('stock_locations', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  premisesId: uuid('premises_id'),
  warehouseId: uuid('warehouse_id'),
  name: text('name').notNull(),
  kind: text('kind').notNull(),
  sellable: boolean('sellable').notNull(),
})

// 0001, 0019: the master catalogue (spec §6; Step 2.1)
export const masterProducts = pgTable('master_products', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  genericName: text('generic_name').notNull(),
  brandName: text('brand_name'),
  strength: text('strength'),
  dosageForm: text('dosage_form'),
  route: text('route'),
  manufacturer: text('manufacturer'),
  registrationReference: text('registration_reference'),
  lifecycle: text('lifecycle').$type<'Draft' | 'Reviewed' | 'Approved' | 'Active' | 'Suspended' | 'Withdrawn'>().notNull(),
  baseUnit: text('base_unit').notNull(),
  productNumber: bigint('product_number', { mode: 'number' }).notNull().unique(),
  category: text('category').$type<'Medicine' | 'Medical supply' | 'Cosmetic' | 'Other'>().notNull(),
  storage: text('storage'),
  demo: boolean('demo').notNull(),
  revision: integer('revision').notNull(),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  reviewedBy: uuid('reviewed_by'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  approvedBy: uuid('approved_by'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  suspendedBy: uuid('suspended_by'),
  suspendedAt: timestamp('suspended_at', { withTimezone: true }),
  suspendedAs: text('suspended_as').$type<'Owner' | 'Pharmacist'>(),
  // 0021: TRA tax code (ADR 0008); provisional until confirmed by the Owner
  taxCode: text('tax_code').$type<'A' | 'B' | 'C' | 'D' | 'E'>().notNull(),
  taxCodeConfirmedBy: uuid('tax_code_confirmed_by'),
  taxCodeConfirmedAt: timestamp('tax_code_confirmed_at', { withTimezone: true }),
})

// 0001, 0019: packs with factors in base units; GTIN as supplied, internal code separate (§6.3)
export const productPacks = pgTable('product_packs', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  productId: uuid('product_id').notNull(),
  code: text('code').notNull(),
  label: text('label').notNull(),
  factor: integer('factor').notNull(),
  gtin: text('gtin'),
  internalCode: text('internal_code').notNull(),
  retiredOn: date('retired_on'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// 0001, 0020: pharmacist-approved regulatory classification per product (spec §3.2; AC-05, AC-06)
export const regulatoryRuleVersions = pgTable('regulatory_rule_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  productId: uuid('product_id').notNull(),
  version: integer('version').notNull(),
  status: text('status').$type<'Draft' | 'Pending review' | 'Approved' | 'Suspended'>().notNull(),
  permittedCategories: text('permitted_categories').array().$type<Array<'Wholesale Pharmacy' | 'Retail Pharmacy' | 'ADDO'>>().notNull(),
  prescriptionRequired: boolean('prescription_required').notNull(),
  controlled: boolean('controlled').notNull(),
  sourceReference: text('source_reference').notNull(),
  sourceAuthority: text('source_authority'),
  sourceCheckedOn: date('source_checked_on'),
  effectiveFrom: date('effective_from').notNull(),
  effectiveTo: date('effective_to'),
  demo: boolean('demo').notNull(),
  revision: integer('revision').notNull(),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  submittedBy: uuid('submitted_by'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  approvedBy: uuid('approved_by'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  suspendedBy: uuid('suspended_by'),
  suspendedAt: timestamp('suspended_at', { withTimezone: true }),
})

// 0021: which products a premises stocks, with optional stock levels in base units (spec §6.2, V2.1 §7)
export const premisesAssortments = pgTable('premises_assortments', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  premisesId: uuid('premises_id').notNull(),
  productId: uuid('product_id').notNull(),
  active: boolean('active').notNull(),
  minQty: integer('min_qty'),
  reorderPoint: integer('reorder_point'),
  maxQty: integer('max_qty'),
  revision: integer('revision').notNull(),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  // 0022: pharmacist authorization of a prescription or controlled medicine in this range, bound to a rule version
  authorizedBy: uuid('authorized_by'),
  authorizedAt: timestamp('authorized_at', { withTimezone: true }),
  authorizationCredentialId: uuid('authorization_credential_id'),
  authorizedRuleVersionId: uuid('authorized_rule_version_id'),
})

// 0022: append-only history of range authorizations and withdrawals; written only by a trigger
export const premisesAssortmentAuthorizations = pgTable('premises_assortment_authorizations', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  assortmentId: uuid('assortment_id').notNull(),
  premisesId: uuid('premises_id').notNull(),
  productId: uuid('product_id').notNull(),
  kind: text('kind').notNull(),
  byUserId: uuid('by_user_id').notNull(),
  credentialId: uuid('credential_id'),
  ruleVersionId: uuid('rule_version_id'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
})

// 0021: price per pack in whole TZS, organization-wide (premises_id null) or per premises; never changed (V2.1 §3)
export const priceEntries = pgTable('price_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  premisesId: uuid('premises_id'),
  productId: uuid('product_id').notNull(),
  packId: uuid('pack_id').notNull(),
  priceTzs: bigint('price_tzs', { mode: 'number' }),
  followsOrganization: boolean('follows_organization').notNull(),
  effectiveFrom: date('effective_from').notNull(),
  status: text('status').$type<'Active' | 'Cancelled'>().notNull(),
  reason: text('reason'),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  cancelledBy: uuid('cancelled_by'),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
})

export const stockBatches = pgTable('stock_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  productId: uuid('product_id').notNull(),
  batchNumber: text('batch_number').notNull(),
  expiry: date('expiry').notNull(),
  status: text('status').$type<'Available' | 'Quarantined' | 'Recalled' | 'Damaged' | 'Suspended'>().notNull(),
  // 0023: optional; cost comes with goods receipts in Phase 3 (the receipt line's total, whole TZS)
  unitCostTzs: bigint('unit_cost_tzs', { mode: 'number' }),
  // 0025: who created it; the latest status change's who, why and when (every change: stockBatchStatusChanges)
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by'),
  statusChangedBy: uuid('status_changed_by'),
  statusReason: text('status_reason'),
  statusReference: text('status_reference'),
  statusIdempotencyKey: text('status_idempotency_key'),
  statusRequestHash: text('status_request_hash'),
  statusChangedAt: timestamp('status_changed_at', { withTimezone: true }),
})

// 0025: every status a batch has had (from null: created), kept for good; written only by a trigger
export const stockBatchStatusChanges = pgTable('stock_batch_status_changes', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  fromStatus: text('from_status'),
  toStatus: text('to_status').notNull(),
  changedBy: uuid('changed_by'),
  reason: text('reason'),
  reference: text('reference'),
  credentialIds: uuid('credential_ids').array(),
  idempotencyKey: text('idempotency_key'),
  requestHash: text('request_hash'),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull(),
})

// 0023: one posting per business document, claimed by its idempotency key; written only by post_stock and
// reverse_stock_posting, never changed or deleted (spec §7.1, AC-14, AC-18)
export const stockPostings = pgTable('stock_postings', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  documentType: text('document_type')
    .$type<'opening_stock' | 'purchase_receipt' | 'adjustment' | 'quarantine' | 'release' | 'sale' | 'reversal' | 'stock_count'>()
    .notNull(),
  documentId: text('document_id').notNull(),
  reason: text('reason'),
  actorUserId: uuid('actor_user_id').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  postedAt: timestamp('posted_at', { withTimezone: true }).notNull().defaultNow(),
  allowNegative: boolean('allow_negative').notNull(),
  reversesPostingId: uuid('reverses_posting_id'),
  requestHash: text('request_hash').notNull(),
})

export const inventoryMovements = pgTable('inventory_movements', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  movementType: text('movement_type').notNull(),
  locationId: uuid('location_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  quantity: integer('quantity').notNull(),
  reason: text('reason').notNull(),
  sourceDocumentType: text('source_document_type').notNull(),
  sourceDocumentId: text('source_document_id').notNull(),
  actorUserId: uuid('actor_user_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  reversesMovementId: uuid('reverses_movement_id'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  postedAt: timestamp('posted_at', { withTimezone: true }).notNull().defaultNow(),
  // 0023: the posting it belongs to and its line number (null only on rows from before 0023)
  postingId: uuid('posting_id'),
  lineNo: integer('line_no'),
})

export const stockBalances = pgTable(
  'stock_balances',
  {
    organizationId: uuid('organization_id').notNull(),
    locationId: uuid('location_id').notNull(),
    batchId: uuid('batch_id').notNull(),
    onHand: integer('on_hand').notNull(),
    reserved: integer('reserved').notNull(),
  },
  (t) => [primaryKey({ columns: [t.locationId, t.batchId] })],
)

// 0026: a count sheet per location (one open at a time); changed only through the count functions
export const stockCounts = pgTable('stock_counts', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  premisesId: uuid('premises_id').notNull(),
  locationId: uuid('location_id').notNull(),
  status: text('status').$type<'Open' | 'Submitted' | 'Approved' | 'Rejected' | 'Cancelled'>().notNull(),
  openKey: text('open_key').notNull(),
  openedBy: uuid('opened_by').notNull(),
  openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
  submittedBy: uuid('submitted_by'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decisionReason: text('decision_reason'),
  postingId: uuid('posting_id'),
})

// 0026: one batch on a count sheet: expected (when opened; never shown to the counter), counted, balance at count
export const stockCountLines = pgTable('stock_count_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  countId: uuid('count_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  expectedQty: integer('expected_qty'),
  countedQty: integer('counted_qty'),
  countedBy: uuid('counted_by'),
  countedAt: timestamp('counted_at', { withTimezone: true }),
  balanceAtCount: integer('balance_at_count'),
  movedSinceOpen: boolean('moved_since_open'),
})

// 0026: every figure entered on a count sheet, kept for good (a recount never erases who counted first)
export const stockCountEntries = pgTable('stock_count_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  countId: uuid('count_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  countedQty: integer('counted_qty').notNull(),
  countedBy: uuid('counted_by').notNull(),
  countedAt: timestamp('counted_at', { withTimezone: true }).notNull(),
  balanceAtCount: integer('balance_at_count').notNull(),
})

// 0024: each nightly check of one organization's ledger (drift and negative balances); never changed or deleted
export const ledgerCheckRuns = pgTable('ledger_check_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }).notNull().defaultNow(),
  status: text('status').$type<'ok' | 'problems' | 'failed'>().notNull(),
  driftCount: integer('drift_count'),
  negativeCount: integer('negative_count'),
})

export const offlineSyncEvents = pgTable(
  'offline_sync_events',
  {
    eventId: uuid('event_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    // 0005: the enrolled terminal; actor and synced-by recorded separately
    terminalId: uuid('terminal_id').notNull(),
    sequence: bigint('sequence', { mode: 'number' }).notNull(),
    schemaVersion: integer('schema_version').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status').$type<'pending' | 'accepted' | 'accepted_with_exception' | 'rejected' | 'review_required'>().notNull(),
    outcome: jsonb('outcome').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    premisesId: uuid('premises_id').notNull(),
    actorUserId: uuid('actor_user_id').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    syncedByUserId: uuid('synced_by_user_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.eventId] })],
)

// 0005: status history, written by a trigger on users
export const userStatusChanges = pgTable('user_status_changes', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  userId: uuid('user_id').notNull(),
  status: text('status').$type<'Active' | 'Suspended'>().notNull(),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
})

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  fullName: text('full_name').notNull(),
  email: text('email'),
  status: text('status').$type<'Active' | 'Suspended'>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // 0002: link to the login identity in the auth schema
  authUserId: uuid('auth_user_id').unique(),
})

export const roleAssignments = pgTable('role_assignments', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  userId: uuid('user_id').notNull(),
  role: text('role')
    .$type<'Owner' | 'General Manager' | 'Superintendent / PIC' | 'PharmTech' | 'Inventory Officer' | 'Cashier' | 'System Administrator'>()
    .notNull(),
  premisesId: uuid('premises_id'),
  effectiveFrom: date('effective_from').notNull(),
  effectiveTo: date('effective_to'),
})

// 0001, 0012: professional credentials (§3.3, AC-04)
export const professionalCredentials = pgTable('professional_credentials', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  userId: uuid('user_id').notNull(),
  premisesId: uuid('premises_id').notNull(),
  designation: text('designation')
    .$type<'Pharmacist' | 'Pharmaceutical Technologist' | 'Pharmaceutical Assistant' | 'ADDO Dispenser'>()
    .notNull(),
  registrationNumber: text('registration_number').notNull(),
  issuingAuthority: text('issuing_authority').notNull(),
  status: text('status').$type<'Pending verification' | 'Verified' | 'Expired' | 'Suspended'>().notNull(),
  expiry: date('expiry').notNull(),
  /** 0001; superseded by verifiedAt (0012), no longer written. */
  verifiedOn: date('verified_on'),
  evidenceDocumentId: uuid('evidence_document_id'),
  verifiedBy: uuid('verified_by'),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// 0012: uploaded documents (credential evidence); the bytes live in a DocumentStore
export const documents = pgTable('documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  kind: text('kind').$type<'Credential evidence' | 'Licence evidence'>().notNull(), // 0014: licence evidence
  contentType: text('content_type').$type<'application/pdf' | 'image/jpeg' | 'image/png'>().notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  storageKey: text('storage_key').notNull().unique(),
  uploadedBy: uuid('uploaded_by').notNull(),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }).notNull().defaultNow(),
})

// 0003: POS terminals (ADR 0004 §2)
export const terminals = pgTable('terminals', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  premisesId: uuid('premises_id').notNull(),
  registerCode: text('register_code').notNull(),
  label: text('label').notNull(),
  publicKey: jsonb('public_key'),
  status: text('status').$type<'pending' | 'active' | 'revoked'>().notNull(),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  enrolledAt: timestamp('enrolled_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedBy: uuid('revoked_by'),
  revokedReason: text('revoked_reason'),
})

export const terminalEnrolmentCodes = pgTable('terminal_enrolment_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  terminalId: uuid('terminal_id').notNull(),
  codeHash: text('code_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// 0001, 0008, 0017: the audit log, append-only, one hash chain per organization (spec §14.3)
export const auditEvents = pgTable('audit_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  chainPosition: bigint('chain_position', { mode: 'number' }).notNull(),
  actorUserId: uuid('actor_user_id'),
  actorRole: text('actor_role'),
  premisesId: uuid('premises_id'),
  terminalId: text('terminal_id'),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull(),
  reason: text('reason'),
  correlationId: text('correlation_id'),
  beforeHash: text('before_hash'),
  afterHash: text('after_hash'),
  previousHash: text('previous_hash'),
  recordHash: text('record_hash').notNull(),
  // 0017: the HMAC key's fingerprint, or 'sha256' for records written before keying
  hashKeyId: text('hash_key_id').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
})

// 0017: chain heads recorded at a moment
export const auditCheckpoints = pgTable('audit_checkpoints', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  chainPosition: bigint('chain_position', { mode: 'number' }).notNull(),
  recordHash: text('record_hash').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  recordedBy: uuid('recorded_by'),
})
