# Reporting

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 15. Reporting and analytics

     Dashboard/report                Measures

     Owner overview                  Sales, gross margin, cash position, stock value, low stock, expiry exposure, branch comparison and
                                     exceptions.

     Branch performance              Sales, gross profit, transactions, basket size, discounts, returns and cash variance.

     Inventory health                On hand, reserved, in transit, quarantine, expiry, stock ageing, turns and count variance.

     Procurement                     Supplier spend, open POs, fill rate, purchase price variance, receipt discrepancies and lead time.

     Transfers                       Requested, approved, in transit, partial, discrepancy, completed and fulfilment time.

     Wholesale credit                Balances, credit limit, ageing, overdue invoices, partial payments and statements.

     Compliance                      Licence/credential expiry, inspections, recalls, cold-chain excursions and approvals.

     POS and shifts                  Tender mix, cashier activity, voids, refunds, fiscal state and offline queue.

 Every report identifies date range, timezone, premises scope, currency, filters and data freshness. Reports based on
 capped/incomplete data disclose that limitation.
