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

## Step R2.2 — Payment settlement reconciliation

Snippe collection is built in Phase 4 (Step 4.4). Release 2 adds the finance side.

```text
Build payment reconciliation for Snippe: a daily job that lists payments
(GET /v1/payments, paginated) and the balance (GET /v1/payments/balance), matches them to
our tenders by reference and external_reference, and reports gross, fees and net per
premises and day. Flag mismatches: paid at Snippe but unverified here, verified here but
missing at Snippe, amount differences. Mismatches go to a review queue; nothing is changed
automatically. Feed fees into the accounting journal export. Tests: each mismatch type,
re-running the job is idempotent. Run ledger-security-reviewer.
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
