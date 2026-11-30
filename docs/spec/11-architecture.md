# Architecture

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 13. Application and infrastructure architecture

     Layer                             Responsibility

     Web/PWA client                    React + TypeScript; role/premises-aware UI, offline shell, local DB and scan/print integration.

     API/application services          Authentication, authorization, domain workflows, validation, idempotency, inventory posting and
                                       reporting.

     Relational database               PostgreSQL recommended as production transactional source of truth; migrations and backups.

     Background workers                Sync reconciliation, reminders, callbacks, reports, alerts and retry queues.

     Integration adapters              TRA fiscal, payment providers, SMS/WhatsApp/email, printers and future insurance.

     Observability                     Structured logs, metrics, tracing, health checks, alerts and audit review.

 13.1 API design
  • Version routes and event schemas; derive tenant/premises context from authenticated identity, not client-supplied IDs
    alone.

  • Idempotency keys for sale, payment, receipt, transfer and sync submissions.

  • Expose workflow commands (approve, dispatch, receive, post, quarantine, release) rather than arbitrary status mutation.

  • Stable error codes and actionable validation; isolate fiscal/payment adapters from inventory/POS domain.

 13.2 Core API domains
 Identity/sessions; organizations/legal entities; premises/licences; users/credentials; catalogue/rules; suppliers/procurement;
 receiving; inventory/batches; allocations/transfers; POS/dispensing; payments; fiscal; recalls/cold chain; offline sync;
 reports; documents/audit.

 13.3 Deployment and environments
 Production may use managed cloud hosting, PostgreSQL, API services, workers, object storage, TLS, monitoring and
 per-outlet desktop/tablet browsers. Define hosting region and cross-border processing before selection. Separate
 development, staging and production; run migrations/tests before deployment; retain rollback/forward-recovery and
 pending-offline-event compatibility plans.
