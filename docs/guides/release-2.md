# Release 2 — Wholesale, payments, fiscal, finance

Start these only after the Phase 4 gate. Working solo, do them one at a time; fiscal comes first if the pilot needs single-entry fiscal receipts.

## Step R2.1 — TRA VFD integration

```text
Build the fiscal module behind an adapter interface per docs/spec/08-pos-payments-fiscal.md
§10.3, using the API documentation from our chosen VFD supplier (I'll paste or attach it).
States: Not configured, Pending, Confirmed, Failed, Credit note. Submissions go through
the job queue with retries and idempotency; receipts show the fiscal reference only
after confirmation. Never invent a fiscal number. Tests: AC-26 and supplier sandbox
contract tests. Run compliance-reviewer.
```

## Step R2.2 — Payment aggregator

```text
Integrate our chosen payment aggregator behind an adapter: initiate push payment,
signed callback handling (verify signatures, idempotent), status polling fallback,
settlement reconciliation report. A tender becomes Verified only from a verified
callback or settlement. Tests: AC-25, replayed callback, forged signature refused.
Run ledger-security-reviewer.
```

## Step R2.3 — Wholesale

```text
Build wholesale per docs/spec/06-workflows.md §8.5 (Make Prompt 9 §4): wholesale
premises, business customers with licence verification status, quotations, credit
limits (add a creditDecision rule to packages/rules with tests), batch reservation, invoices, partial payments, ageing,
statements. Unverified payment claims never reduce receivables. Run compliance-reviewer.
```

## Step R2.4 — Accounting export and replenishment

```text
Add a daily accounting journal export (sales, COGS by batch cost, purchases, payments)
in the format of our accounting package, and replenishment suggestions: suggested
POs from min/max and reorder points, suggested transfers for stock near expiry.
Tests: journal totals reconcile to posted movements and sales (AC-30).
```

## Step R2.5 — Owner dashboards

```text
Build owner dashboards per docs/spec/13-reporting.md: sales, margin, stock value,
expiry risk, transfers in transit, shift variances, sync and fiscal health, per
premises and consolidated. Every KPI shows its scope, period and last update time,
and reconciles to posted records (AC-30).
```
