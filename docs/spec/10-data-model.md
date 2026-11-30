# Data Model

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 12. Revised relational data model

 This is the logical domain model. Physical naming and normalization may vary, but relationships and audit properties must
 be retained. Tenant-owned records carry organization_id directly or through rigorously enforced parent relationships.

     Domain / entities                           Key fields and purpose

     organizations; legal_entities               Tenant boundary, legal name, registration, TIN, status, currency.

     premises; premises_licenses                 Outlet category, address, status; authority, licence type/number, validity, evidence.

     professional_credentials;                   User designation, council number, status, verification; premises, scope, effective dates.
     professional_assignments

     warehouses; stock_locations                 Authorized stockholding location and physical/logical storage positions.

     users; roles; permissions; assignments      Identity, scoped RBAC and terminal access.

     master_products; product_packs              Generic/brand, strength, form, route, manufacturer; pack/UoM, conversion and barcode.

     regulatory_classifications                  Product schedule, restrictions, source, effective dates, approval/version.

     premises_assortments                        Premises product activation, local price and reorder settings.

     suppliers; customers                        Counterparty identity, contact and verification status.

     purchase_orders; PO_lines                   Supplier, destination, status, product, pack, quantity and price.

     goods_receipts; receipt_lines               PO, receiving location, actor, batch, expiry, accepted quantity.

     stock_batches                               Product, batch number, expiry, supplier, status and storage conditions.

     inventory_movements                         Immutable event: location, batch, type, signed quantity, UoM, ref, actor and time.

     stock_balances (projection)                 Rebuildable on-hand, reserved, in-transit and quarantined quantities.

     stock_allocations; stock_transfers;         Source, destination, approval, state, batch, quantity, dispatch and receipt.
     transfer_lines

     recalls; recall_items; quarantine_cases     Source notice, affected batch/quantity, status and resolution.

     temperature_logs; excursions                Location, observation, logger, excursion and disposition.

     prescriptions; dispensing_records           Sale, patient reference, prescriber, credential, product, quantity and rule version.

     pos_terminals; registers; shifts            Premises, device, register, cashier, opening/closing and variance.

     pos_transactions; pos_items                 Client UUID, terminal, premises, cashier, totals, product, batch and quantity.

     payment_transactions; fiscal_transactions   Provider/method/reference/status; adapter, fiscal reference, signature and response.

     offline_sync_events; audit_events           Event UUID, terminal, sequence, schema, status; actor, action, entity, reason, timestamp.

     documents; compliance_obligations           Owner type, evidence, due date, status and reminder.

 12.1 Integrity constraints
  • Foreign keys and tenant scoping prevent cross-organization references.

  • Posted ledger events are immutable; corrections use linked reversal/compensating events.

  • Money uses integer minor units or fixed-precision decimal with explicit TZS; never floating point.

  • Store timestamps in UTC; display in premises timezone Africa/Dar_es_Salaam.

  • Avoid cascade deletion of financial, dispensing or inventory history.

  • Index organization, premises, product, batch, expiry, date, status and reference; reconcile balance projections to ledger
     sums.
