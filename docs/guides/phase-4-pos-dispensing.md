# Phase 4 — POS & dispensing (online)

**Goal:** a cashier can make a correct sale and a pharmacist can dispense a prescription, online, with every rule enforced on the server.

**ACs covered:** AC-08, AC-17, AC-25, AC-26, AC-27.

## Before you start

- Phase 3 gate passed.
- **Blockers before Step 4.1:** hardware tests run and ADR 0005-counter-hardware recorded ([hardware-test.md](hardware-test.md)); user sessions run and findings in the backlog ([usability-test-plan.md](usability-test-plan.md)). Both by 5 Feb 2027.

## Step 4.1 — Counter sale

```text
Build the POS sale screen in apps/pos per docs/spec/08-pos-payments-fiscal.md and
06-workflows.md: premises and open register shift required (premisesActivationIssues),
scan or search, eligibility badges BEFORE stock (productEligibility), FEFO batch
suggestion (fefoOrder) with audited manual override, pack selection (baseUnits),
discounts within limits (saleAmounts), cash tender, receipt printed as ESC/POS via
the print agent on localhost (per docs/spec/07-barcode-printing.md; reprints logged
with user, time and reason) and clearly marked "not a fiscal receipt" until VFD is
live. The server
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

## Step 4.4 — Split tender (Release 1: manual mobile-money references)

> **Snippe collection moved to Release 2 on 7 Dec 2026** (Step 1.9 re-plan, for a 17 May 2027 pilot go-live). In Release 1, build only this:

```text
Implement split tender per docs/spec/08-pos-payments-fiscal.md §10.2: cash plus one or
more mobile-money tenders in one sale. A mobile-money tender is a typed reference and
stays "Unverified" (AC-25); nothing at the counter can make it Verified. A manager can
mark an Unverified tender "Manually reconciled" after checking the merchant statement,
with a reason; it is audited (actor, time, reason), shown apart from Verified
everywhere, and can be undone only by a later audited entry. Shift totals keep cash,
unverified and manually reconciled separate. Refunds of mobile-money sales are cash or
manual refunds with manager approval. Keep the tender model ready for a
PaymentProvider adapter later (a provider-confirmed "Verified" state exists but
nothing sets it yet). Never log full customer phone numbers. Tests first: AC-25, a
cashier cannot reconcile, reconcile needs a reason, shift totals split by state.
Run ledger-security-reviewer.
```

**You check:** a sale paid half cash, half mobile money shows the mobile-money part as Unverified on the receipt and in the shift close until a manager reconciles it.

### Release 2: Snippe collection (kept for later)

Payment provider: **Snippe** (decided in Phase 0; see its ADR). Docs: https://docs.snippe.sh/docs/2026-01-25. Before starting, create two API keys in the Snippe dashboard (development and production) with only `collection:create` and `collection:read` scopes, and copy the webhook signing secret (`whsec_...`). Put them in `.env`; never in code.

```text
Implement split tender and Snippe mobile-money collection. Read docs/spec/08-pos-payments-fiscal.md
§10.2, the Snippe ADR in docs/decisions, and the Snippe docs at
https://docs.snippe.sh/docs/2026-01-25 (payments, webhooks, authentication, error handling).
Plan first and wait for approval. Requirements:

1. Split tender: cash plus one or more mobile-money tenders in one sale. Each non-cash
   tender starts as "Unverified" and becomes "Verified" ONLY from a signature-verified
   webhook or a status check. Shift totals keep verified and unverified separate.
2. A PaymentProvider adapter interface in apps/api (initiate, getStatus, verifyWebhook),
   with a Snippe implementation, so the provider can change later.
3. Initiate: POST https://api.snippe.sh/v1/payments (payment_type "mobile", amount in whole
   TZS, customer phone in +255 format, external_reference = our tender id, metadata with
   sale and premises ids). Bearer auth from SNIPPE_API_KEY. Refuse mobile-money tenders
   under TZS 500 at the counter. Idempotency-Key must be 30 chars or fewer: derive it
   deterministically from the tender id (e.g. base32 of a hash) and test that a retry
   reuses the same key.
4. Calls go through the job queue, not directly from the request, with exponential
   backoff on 429 (limit 60 req/min; respect X-Ratelimit-* headers).
5. Webhook endpoint POST /v1/payments/webhooks/snippe: verify X-Webhook-Signature =
   hex HMAC-SHA256 of "{X-Webhook-Timestamp}.{raw body}" with SNIPPE_WEBHOOK_SECRET,
   constant-time compare, reject timestamps older than 5 minutes, verify against the
   raw bytes (configure Fastify to keep the raw body for this route). Return 2xx fast,
   process asynchronously, deduplicate by event id. Handle payment.completed,
   payment.failed, payment.voided, payment.expired; ignore unknown events safely.
   Store gross, fees and net from data.settlement for reconciliation.
6. Status fallback: a job polls GET /v1/payments/{reference} for tenders still pending
   after a few minutes; treat expired/failed as final; the cashier can retry with a
   new payment (POST /v1/payments/{reference}/push only to re-send the USSD prompt).
7. Counter UX: show "Waiting for customer to confirm on phone", then Verified/Failed;
   the cashier can switch the tender to cash. Never mark a sale paid on a typed reference.
8. Refunds: Snippe's API has no refund endpoint. Record refunds of mobile-money sales as
   manager-approved cash or manual refunds with a reason, linked to the original tender.
9. Never log the API key, webhook secret or full customer phone numbers.

Tests first: AC-25 (typed reference stays unverified), valid signature accepted, tampered
body / wrong secret / old timestamp rejected, duplicate webhook processed once, status
poll completes a tender whose webhook was lost, idempotency key length <= 30 and stable,
amount < 500 refused. Use recorded sample payloads from the docs; no live calls in CI.
Run ledger-security-reviewer.
```

**You check:** with the development key, pay TZS 500 from your own phone on each network you can (M-Pesa, Airtel Money, Mixx by Yas, Halotel). Confirm the tender turns Verified only after the webhook arrives, and that a declined prompt ends as Failed. Ask Snippe how to test without live money; their docs don't describe a sandbox.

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
