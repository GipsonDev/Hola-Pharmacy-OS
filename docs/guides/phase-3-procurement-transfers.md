# Phase 3 — Procurement & transfers

**Goal:** stock enters only through verified goods receipts and moves between premises only through a transfer that the receiver confirms.

**ACs covered:** AC-10, AC-11, AC-12, AC-13, AC-15, AC-16.

## Before you start

- Gate G2 passed (posting service exists — every step here posts through it).

## Step 3.1 — Suppliers and purchase orders

```text
Build suppliers and purchase orders per docs/spec/06-workflows.md §8.1: multi-line
POs in packs with explicit factors, currency (TZS or USD per V2.1 §6), approval by
Owner/GM with reason. Approval never changes stock. Tests: AC-10 (draft/approved
PO has no stock effect).
```

## Step 3.2 — Goods receipt with several batches per line

```text
Build goods receiving. Each PO line can be received as several batches, each with
batch number, expiry, accepted and damaged quantities; rejected is per line.
Scan or type the GTIN and warn if it doesn't match the product. Capture invoice
quantity and unit price and flag differences from the PO. Accepted units post as
purchase_receipt movements to a sellable location; damaged to Quarantine; expired
can't be accepted. Exchange rate captured at receipt for USD lines; batch cost in TZS.
(This is Make Prompt 7, built for real.) Tests: AC-10, two batches on one line,
over-receipt refused, GTIN mismatch needs a reason. Run ledger-security-reviewer.
```

**You check:** receive one line as two batches with different expiries; both appear in inventory.

## Step 3.3 — Supplier invoices and payables

> **Moved to Release 2 on 7 Dec 2026** (Step 1.9 re-plan, for a 17 May 2027 pilot go-live). Skip this step in Release 1; the prompt is kept here for Release 2. Goods receipt (Step 3.2) still records invoice quantity and price and flags differences.

```text
Add supplier invoices linked to PO and goods receipt (3-way match: quantity and
price differences flagged), payables ageing and payment recording. No general
ledger. Tests: a mismatched invoice is held for review; payments reduce the
balance; amounts are whole TZS.
```

## Step 3.4 — Transfers with all seven states

```text
Build transfers per docs/spec/06-workflows.md §8.2: Draft, Approved, In transit,
Partial received, Discrepancy, Completed, Cancelled. Dispatch scans each batch;
source stock moves to an In-transit location; the receiver scans and records
accepted, short and damaged; the sender can never complete it; a transfer can't
complete until everything is resolved. Tests: AC-11, AC-12, AC-13.
Run ledger-security-reviewer.
```

**You check:** dispatch 30, receive 28 + 2 damaged; the transfer ends in Discrepancy until resolved.

## Step 3.5 — Labels and printing

> **Moved to Release 2 on 7 Dec 2026** (Step 1.9 re-plan). Skip this step in Release 1; the prompt is kept here for Release 2. Receipt printing (ESC/POS through the print agent) is built in Step 4.1 instead, and the hardware tests become a blocker before Step 4.1.

```text
Build label printing per docs/spec/07-barcode-printing.md: product name, internal
code, batch and expiry on a 50 × 25 mm ZPL label; each batch gets its own internal
code that resolves to product + batch when scanned; receipts as ESC/POS. Send jobs
to the print agent on localhost. Log every reprint with user, time and reason.
Tests: label ZPL contains expiry; scanning a batch code resolves the batch.
```

**You check:** print a real label on your bake-off printer and scan it at the counter.

## Step 3.6 — Recalls and cold chain

```text
Build recalls per docs/spec/05-inventory-ledger.md: register a recall notice,
locate affected batches across all premises, block them immediately, then quarantine,
return or dispose with evidence; only a pharmacist approves disposition. Add
temperature logs with configurable ranges; an excursion quarantines the batch
pending a pharmacist decision. Tests: AC-15, AC-16. Run compliance-reviewer.
```

## Gate checklist

- [ ] AC-10 to AC-13, AC-15, AC-16 pass in CI
- [ ] A full PO → receipt → transfer → receipt cycle leaves the drift view empty
