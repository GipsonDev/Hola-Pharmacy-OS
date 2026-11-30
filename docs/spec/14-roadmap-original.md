# Roadmap Original

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 16. Implementation roadmap

     Phase                      Scope                                                                   Exit gate

     0 — Discovery              Confirm entities, premises, licences, professional roles, workflows,    Signed requirements and regulatory
                                hardware, fiscal/payment approach and hosting.                          validation register.

     1 — Tenant foundation      Organization, legal entities, premises, warehouses, locations, users,   Tenant isolation, premises scope and
                                RBAC, credentials, licences and audit.                                  credential tests pass.

     2 — Catalogue/inventory    Products, packs/UoM, rule versions, assortment, batches, ledger,        Ledger reconciliation and eligibility
                                balances, counts and quarantine.                                        tests pass.

     3—                         Suppliers, PO, receipt, central allocation, barcode, transfer state     Receipt-to-dispatch-to-receipt
     Procurement/distribution   machine and discrepancy handling.                                       traceability passes.

     4 — POS/dispensing         POS, FEFO, prescription workflow, returns, shifts, hardware and         POS, batch deduction, authorization
                                controlled offline POS.                                                 and offline tests pass.

     5 — Finance/integrations   Payments, wholesale credit, reports, fiscal and payment adapters.       Provider/TRA acceptance and
                                                                                                        reconciliation evidence.

     6 — Hardening/rollout      Security, privacy, backup, performance, training, SOPs, monitoring      Pilot sign-off and operational
                                and pilot.                                                              readiness.

 Dependencies
  • Do not build production POS before batch ledger, product eligibility and premises authorization are reliable.

  • Do not enable offline sales before idempotency, terminal identity, durable persistence and reconciliation tests pass.

  • Do not claim production fiscal integration before applicable authorization/certification and end-to-end tests.

  • Do not enable regulated live sales before licence, superintendent and staff credential checks.
