# 0011 — Accounting export target: Excel

Status: Accepted, 2 Dec 2026

## Decision

The business keeps its accounts in **Excel**. The daily journal export (sales, COGS by batch cost, purchases, payments; V2.1 §5) produces files that open in Excel, one row per journal line, amounts in whole TZS.

## Reason

Excel is what the accounts are kept in today. There is no accounting package to integrate with.

## Rules out

- Building an import for a specific accounting package (for example Tally, Sage or QuickBooks) in Release 2.
- A general ledger inside Hola (already ruled out by V2.1 §5).

## Consequences

- The export must be readable without macros or add-ins.
- If the business adopts an accounting package later, that is a new decision; the journal content stays the same and only the export format changes.

## Open

- [ ] Confirm the file format with whoever keeps the accounts: CSV (no new dependency) or `.xlsx` (needs a library: ask before adding)
- [ ] Confirm the columns and account names they use today
