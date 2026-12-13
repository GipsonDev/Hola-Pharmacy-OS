# Specification index

Source: *Hola Pharmacy OS Technical Architecture & Product Specification V2.0* (30 Nov 2026), split into one file per module so Claude Code can read only what a task needs. `20-v2.1-additions.md` holds everything agreed after V2.0 (review gaps, targets, decisions). Where they differ, V2.1 additions win.

| File | Spec sections | Read it when working on |
| --- | --- | --- |
| [00-overview](00-overview.md) | 1–2 | Scope, non-goals, assumptions |
| [01-regulatory](01-regulatory.md) | 3 | Licences, scheduling, credentials, rule versions |
| [02-organization-premises](02-organization-premises.md) | 4 | Tenants, premises, warehouses, locations, onboarding |
| [03-roles-access](03-roles-access.md) | 5 | Roles, ABAC, high-risk actions, terminals |
| [04-catalogue-rules](04-catalogue-rules.md) | 6 | Products, packs/UoM, assortment, lifecycle |
| [05-inventory-ledger](05-inventory-ledger.md) | 7 | Ledger, batches, FEFO, counts, recalls, cold chain |
| [06-workflows](06-workflows.md) | 8 | Procurement, transfers, POS, wholesale, returns, shifts |
| [07-barcode-printing](07-barcode-printing.md) | 9 | Identifiers, labels, scanners, printers |
| [08-pos-payments-fiscal](08-pos-payments-fiscal.md) | 10 | POS lifecycle, payments, TRA fiscal states |
| [09-offline-sync](09-offline-sync.md) | 11 | Offline permissions, outbox, replay, conflicts |
| [10-data-model](10-data-model.md) | 12 | Entities and integrity constraints |
| [11-architecture](11-architecture.md) | 13 | Layers, API design, environments |
| [12-security-privacy](12-security-privacy.md) | 14 | Security baseline, PDPA, audit, backup |
| [13-reporting](13-reporting.md) | 15 | Dashboards and reports |
| [14-roadmap-original](14-roadmap-original.md) | 16 | V2.0 phases (superseded by docs/backlog.md) |
| [15-acceptance-criteria](15-acceptance-criteria.md) | 17 | AC-01 … AC-30, performance and UAT (AC-31 added in 20-v2.1-additions §17) |
| [16-deployment-governance](16-deployment-governance.md) | 18–19 | Pilot, go-live checklist, risks, sign-offs |
| [17-references](17-references.md) | 20 | Regulatory and technical sources |
| [20-v2.1-additions](20-v2.1-additions.md) | — | Everything agreed after V2.0 |
