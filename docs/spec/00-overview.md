# Overview

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 1. Executive summary and product objectives

 Hola Pharmacy OS is a multi-branch healthcare inventory, procurement and Point of Sale operating system for Tanzanian
 medicine businesses. It supports ADDO (Duka la Dawa Muhimu), retail pharmacy and wholesale pharmacy operations
 through a centrally managed platform.

     Original objective retained            V2.0 response

     Unstandardized SKU catalogues during   Central master product catalogue, controlled branch assortment, pack/UoM hierarchy and
     branch onboarding                      versioned regulatory classification.

     Shrinkage and human error in bulk      Batch-level receiving, allocation, barcode verification, two-stage dispatch/receipt, discrepancy
     warehouse-to-branch distribution       resolution and immutable movements.

     Batch, expiry and outlet dispensing    Batch traceability, FEFO suggestions, quarantine/recall, outlet-specific medicine rules and
     boundaries                             professional-scope checks.

     Revenue loss during network/power      Offline POS with durable local event queue, explicit offline permissions, controlled reconciliation
     outages                                and visible sync status.

 Product vision
 Give owners and management consolidated visibility while allowing each premises to operate within its own licensed scope,
 assigned professional authority, inventory position and approved product assortment.

 Core success measures
  • Every posted stock movement identifies product, batch, quantity, UoM, location, actor, time, reason and source document.

  • Transfers require independent dispatch and receipt; discrepancies remain visible until resolved.

  • Expired, recalled, quarantined or damaged stock cannot be sold through normal POS.

  • Offline transactions survive refresh/restart and replay idempotently.

  • Branch and consolidated reports reconcile to posted transactions and ledger movements.

## 2. Scope, assumptions and non-goals

 V1 scope
  • Multi-tenant organization setup, owner dashboard and branch context switcher.

  • Premises, branches, warehouses, stock locations, POS terminals and registers.

  • ADDO, retail pharmacy and wholesale operating profiles.

  • Master catalogue, branch assortment, suppliers, procurement and goods receiving.

  • Batch/expiry inventory ledger, stock counts, allocations and transfers.

  • Barcode generation, label printing, POS scanning and UoM conversion.

  • FEFO support, prescription workflow capture and dispensing audit trail.

  • POS, TZS cash/mobile-money tender capture, receipts and shift reconciliation.

  • Offline POS, sync centre, conflict handling and exception review.

  • Financial/management reporting, wholesale credit and compliance reminders.

 Non-goals / boundaries
  • The application does not issue or renew TMDA, Pharmacy Council, ADDO, premises, wholesale or import/export licences.

  • It does not determine a person's legal professional scope or independently authorize a medicine for sale.

  • It is not automatically a TRA-approved fiscal device or EFDMS integrator.

  • Payment method options do not constitute live gateway integrations; provider onboarding, callbacks and settlement must be
    implemented separately.

  • Insurance/NHIF claims, e-prescriptions, IoT sensors and cross-border operations are not assumed in the initial release.

 Geographic boundary
 This edition is scoped to Tanzania Mainland. The 2025 Scheduling of Medicines Regulations specify their scope as
 Tanzania Mainland. Do not market this edition as Zanzibar-ready without a separate legal and operational review.

 Assumptions to confirm
  • Client supplies accurate legal entity, premises, licence, professional, supplier and product information.

  • A qualified superintendent / pharmacist-in-charge validates configured medicine rules and dispensing workflows.

  • Every warehouse/receiving hub is assessed for authorization appropriate to its actual activities.

  • Client confirms hosting region, backup retention, outlet count, concurrent terminals, hardware and offline limits.
