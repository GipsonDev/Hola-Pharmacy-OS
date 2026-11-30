# Roles Access

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 5. Roles and access control

     Role                              Scope and boundary

     Owner                             Enterprise commercial governance, users, premises, catalogue, finance and consolidated reporting.
                                       Cannot override legal/professional controls.

     General Manager                   Assigned branches; approve purchasing, transfers, supplier invoices, price tiers and operational
                                       exceptions within scope.

     PharmTech / Inventory Officer     Assigned warehouse/premises; receive stock, capture batches, label, count and
                                       prepare/dispatch/receive transfers. Dispensing requires separate validation.

     Cashier                           Assigned POS register; scan, take authorized tender, issue receipt and reconcile shift. No
                                       medicine-rule override or stock write-off by default.

     Superintendent /                  Authorized premises; approve professional configuration, oversee restricted dispensing, recalls and
     Pharmacist-in-Charge              professional exceptions.

     System Administrator              Technical administration; no default access to prescription content or business financial data.

 5.1 Authorization model
 Use RBAC plus attributes: organization, legal entity, premises, stock location, terminal, credential status, professional
 scope, transaction state and active rule version. Enforce permissions in API services, not merely by hiding interface
 controls.

 5.2 High-risk actions
  • Reason codes and audit records for price overrides, adjustments, write-offs, refunds, manual batch selection, controlled
    medicine actions, supplier changes and rule changes.

  • Dual approval for configured high-risk actions where client policy requires it.

  • Immediate user suspension and session revocation, including offline session expiry policy.

 5.3 Terminal security
 Each terminal has a unique device identity and premises assignment. Offline credentials are scoped, time-limited and
 revocable on reconnection. Shared cashier accounts are not acceptable for accountable transactions.
