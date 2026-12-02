# Phase 4 — POS & dispensing (online)

**Goal:** a cashier can make a correct sale and a pharmacist can dispense a prescription, online, with every rule enforced on the server.

**ACs covered:** AC-08, AC-17, AC-25, AC-26, AC-27.

## Before you start

- Phase 3 gate passed. Printer and scanner chosen (Phase 0 hardware ADR).

## Step 4.1 — Counter sale

```text
Build the POS sale screen in apps/pos per docs/spec/08-pos-payments-fiscal.md and
06-workflows.md: premises and open register shift required (premisesActivationIssues),
scan or search, eligibility badges BEFORE stock (productEligibility), FEFO batch
suggestion (fefoOrder) with audited manual override, pack selection (baseUnits),
discounts within limits (saleAmounts), cash tender, receipt printed via the print
agent and clearly marked "not a fiscal receipt" until VFD is live. The server
commit endpoint re-checks everything and posts through the posting service with an
idempotency key. Tests: AC-08, AC-17. Run ledger-security-reviewer and
compliance-reviewer.
```

**You check:** scan-to-cart time feels instant on your counter device; a not-ready premises shows the checklist instead of products.

## Step 4.2 — Prescriptions and dispensing

```text
Build prescriptions per docs/spec/06-workflows.md §8.4 (Make Prompt 5, for real):
capture with a pseudonymous patient reference, prescriber details, items; review
only by a pharmacist with a verified credential at that premises; approval opens
dispensing with FEFO batch and rule version recorded, then hands over to POS with
the line locked to the approved quantity; refusal records a reason. Never log
prescription content. Tests: AC-04, Cashier and Owner cannot approve, expired
credential blocks, dispensing record keeps batch + rule version. Run compliance-reviewer.
```

**You check:** walk through approve and refuse as the pharmacist. Ask your pharmacist to try it.

## Step 4.3 — Sales history and returns

```text
Build sales history (Make Prompt 6, for real) with payment status and fiscal status
columns, filters by date, premises and status, receipt reprint, and returns: capped
at sold quantity minus earlier returns, returned stock goes to Quarantine (never
straight to sellable), refund recorded separately and needs manager approval with
a reason. Tests: AC-25 (typed mobile-money reference stays unverified), AC-26,
AC-27 (refund audited).
```

## Step 4.4 — Split tender and mobile money claims

```text
Allow split tender (cash + one or more mobile money / card) in one sale. Non-cash
tenders are "Unverified reference" until confirmed (manual verification screen for
now; aggregator callbacks come in Release 2). Shift totals separate verified from
unverified. Tests: AC-25.
```

## Step 4.5 — Shifts

```text
Build register shifts: open with float, close with counted cash per tender,
variance recorded and never silently corrected, manager review. Closing report is
clearly not a fiscal Z-report. Tests: variance preserved; sales need an open shift.
```

## Gate checklist

- [ ] AC-08, AC-17, AC-25, AC-26, AC-27 pass in CI
- [ ] A cashier completes 20 sales on the real counter device without help
- [ ] Pharmacist has signed off the dispensing flow
