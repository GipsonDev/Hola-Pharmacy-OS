# Pos Payments Fiscal

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 10. POS, payments and fiscal integration

 10.1 POS lifecycle
 Cart draft → product/batch validation → prescription/professional checks → price/tax calculation → tender allocation →
 transaction commit → stock ledger posting → receipt → fiscal submission (if enabled) → reconciliation.

 10.2 Payments
 UI may support TZS cash, split tender, M-Pesa, Airtel Money, Mixx by Yas, HaloPesa, bank transfer and card. In V1, these
 may be manually recorded unless a provider integration is delivered.

  • A typed mobile-money reference is a claimed reference, not verified payment.

  • Integration requires merchant account, signed callback validation, idempotency, transaction states, settlement reconciliation
     and refund handling.

  • Support pending, confirmed, failed, reversed and manually reconciled states.

 10.3 TRA fiscal adapter
 Keep fiscal adapter modular. Before production use, confirm the taxpayer's applicable TRA-approved fiscal arrangement,
 EFDMS/API eligibility, authorization/certification, security, payload, signing, QR verification, cancellation/credit-note and
 offline procedures.

     Fiscal state                      Meaning

     NOT CONFIGURED                    Fiscal integration not enabled; ordinary receipt status shown clearly.

     PENDING                           Sale committed; fiscal request queued or awaiting response.

     CONFIRMED                         Fiscal response/reference stored; fiscal receipt may be printed.

     FAILED                            Submission rejected/timed out; transaction retained and exception visible.

     CANCELLED / CREDIT NOTE           Approved reversal/correction linked to original fiscal record.

 Never label an ordinary POS receipt as a TRA fiscal receipt. A successful test API call is not proof of authorization or
 certification.

 10.4 Offline fiscal operation
 Do not invent fiscal numbers or claim confirmation while offline. If lawfully permitted, retain a pending transaction for
 approved reconciliation; otherwise block or use the regulator-approved fallback.
