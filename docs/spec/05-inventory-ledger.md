# Inventory Ledger

> Source: Hola Pharmacy OS Technical Architecture & Product Specification V2.0 (30 Nov 2026), extracted from the PDF. Tables lost their borders in extraction; the PDF remains authoritative for layout. Changes since V2.0 live in `20-v2.1-additions.md`.

## 7. Inventory, batches and stock ledger

 7.1 Append-only ledger
 The authoritative inventory history is an immutable ledger, not an editable quantity field. A balance projection may be
 maintained for performance but must be reproducible from posted events.

     Movement                              Required behaviour

     Purchase receipt                      Increase receiving location; link goods receipt, supplier, PO and batch.

     Transfer dispatch                     Decrease source available stock and create in-transit custody.

     Transfer receipt                      Increase destination stock only for verified quantity.

     Sale / dispense                       Decrease exact batch and UoM quantity; link sale/dispensing record.

     Customer return                       Quarantine pending authorized disposition; never auto-return to sellable stock.

     Supplier return                       Decrease approved/quarantined stock; link supplier return/credit note.

     Adjustment / count variance           Reason, evidence, approval and compensating movement.

     Damage / expiry / recall / disposal   Block/quarantine stock and record resolution evidence.

 7.2 Batch model
 Capture product, manufacturer batch number, expiry/manufacture dates where available, supplier, receipt reference, source
 premises, current location, initial quantity, status, storage conditions and documents. A batch can exist at multiple locations;
 each location balance remains traceable.

 7.3 FEFO and eligibility
 FEFO is an allocation policy, not a substitute for eligibility checks. Exclude expired, recalled, quarantined, damaged,
 suspended or otherwise blocked batches. Validate outlet classification, prescription requirements and staff authorization
 before sale.

 7.4 Negative stock and counts
 The server must not silently accept negative inventory as normal. A completed offline receipt may be retained while
 reconciliation raises a negative projection exception. Resolve with investigation and a separate approved ledger movement.
 Counts record scope, counter, time, variance and approval; never overwrite historical balances.

 7.5 Recall, quarantine and cold chain
 Recall case identifies notice, affected product/batches, premises, quantities and actions. Locate and block stock, create
 quarantine tasks, record returns/disposal and reconcile all quantities. For temperature-controlled goods, store required
 range, location and observations; excursion triggers alert/quarantine and release requires authorized decision.
