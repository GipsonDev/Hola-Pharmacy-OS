# 0008 — VAT tax codes for medicines and other goods

Status: Provisional, 2 Dec 2026 · review by 28 Feb 2027

## Decision

Until the tax adviser confirms:

| Products | TRA tax code |
| --- | --- |
| Medicines and pharmaceutical products | D (exempt) |
| All other goods | A (standard, 18%) |

Medical supplies count as pharmaceutical products here (D), as part of the same provisional assumption (8 Dec 2026, Step 2.3). A new product gets its category's code; the Owner changes or confirms it per product.

Tax codes are stored **per product**, not per category, so the adviser's per-product answers can be applied without a schema change. The tax-line rounding rule is still open; amounts stay in whole TZS (non-negotiable 2).

## Reason

Phase 2 needs a tax code on every product (V2.1 §3). This split is a working assumption that lets catalogue and price work start. It is not tax advice: the person who made the decision is not a tax adviser.

## Rules out

- Hard-coding a tax code by product category in the rules or the POS.
- Treating these codes as final in receipts, reports or the accounting export before they are confirmed.

## Why provisional

The tax adviser has not yet confirmed the treatment per product or the rounding rule.

## To confirm by 28 Feb 2027

- [ ] Tax adviser confirms the code for each product group (and any medicine that is not exempt)
- [ ] Tax adviser confirms the rounding rule for tax lines in whole TZS
- [ ] A new ADR replaces this one with the confirmed treatment
