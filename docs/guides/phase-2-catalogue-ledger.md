# Phase 2 — Catalogue, rules & ledger

**Goal:** the master catalogue with packs, pharmacist-approved rule versions, prices and tax codes, and a posting service that is the only way stock changes.

**ACs covered:** AC-05, AC-06, AC-07, AC-09, AC-14. **Gate G2:** these pass and the ledger rebuild matches balances.

## Before you start

- Phase 1 gate passed. VAT treatment decision recorded (Phase 0) or tax codes marked provisional.
- A pharmacist available to review rule versions.

## Step 2.1 — Products and pack hierarchy

```text
Build the catalogue module per docs/spec/04-catalogue-rules.md: master products
(generic, brand, strength, form, route, manufacturer, registration reference,
lifecycle), packs with factors (box → strip → tablet), GTIN kept exactly as
supplied and a separate internal code. Use validatePacks and baseUnits from
packages/rules. Lifecycle: Draft → Reviewed → Approved → Active; only Active
products are sellable. Plan first. Tests: AC-09 (1 box = 100 tablets, invalid
factors refused). Seed one fictional product with a full hierarchy, labelled demo.
```

**You check:** create a product with three packs; try a factor of 0 or 2.5 and confirm it is refused.

## Step 2.2 — Regulatory rule versions

```text
Build regulatory rule versions per docs/spec/01-regulatory.md and 04-catalogue-rules.md:
permitted premises categories, prescription required, controlled flag, source
reference, effective dates, status Draft → Pending review → Approved → Suspended.
Only a user with a verified pharmacist credential approves; Owner cannot.
Use productEligibility and activeRuleVersion from packages/rules everywhere.
Sales store the rule version they used. Tests: AC-05, AC-06 (ADDO cannot sell
outside its ruleset even with stock). Run compliance-reviewer.
All seeded classifications are labelled "fictional demo — pharmacist to confirm".
```

**You check:** as Owner, try to approve a rule version; it must be refused. Ask your pharmacist to review the screen.

## Step 2.3 — Assortment, prices and tax codes

```text
Add premises assortment (which products each premises stocks, with min/max and
reorder point) and price lists per premises with effective dates, price per pack
in whole TZS. Add a TRA tax code (A–E) per product per docs/spec/20-v2.1-additions.md §3.
Plan first; this is a migration. Tests: price resolution by date and premises,
no fractional TZS, a product not in a premises' assortment can't be sold there.
```

## Step 2.4 — Posting service and ledger

```text
Build the inventory posting service: the ONLY code path that inserts
inventory_movements. It takes a business document (receipt, sale, transfer,
adjustment…), validates with packages/rules (stockBuckets, eligibility), writes
movements with an idempotency key inside withTenant(), and returns the result.
Corrections create linked reversals. Add a nightly job (pg-boss — ask before adding)
that checks stock_balance_drift and negative_stock_exceptions and raises an alert.
Plan first and wait. Tests: AC-14 (no edit/delete; reversal works), idempotent
posting, property test that rebuilding balances from movements equals the projection.
Run ledger-security-reviewer.
```

**You check:** read the posting service yourself line by line. This is the heart of the system.

## Step 2.5 — Batches, quarantine and counts

```text
Build batches (batch number, expiry, status, cost) and the inventory screen with
Physical / Available / Reserved / Quarantined / Expired columns (stockBuckets),
move-to-quarantine with reason, and stock counts: count sheet per location,
variances become count_variance movements, approval required for staff roles.
Tests: AC-07 (expired/recalled/quarantined excluded from sale and FEFO), counts
never edit history. Run ledger-security-reviewer.
```

**You check:** the expired batch shows under Expired and every row adds up.

## Gate G2 checklist

- [ ] AC-05, AC-06, AC-07, AC-09, AC-14 pass in CI
- [ ] Ledger rebuild = balances on a seeded database (drift view empty)
- [ ] Pharmacist has reviewed the rule-version screen and the demo labels
