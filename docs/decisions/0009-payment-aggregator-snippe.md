# 0009 — Payment aggregator: Snippe

Status: Accepted, 2 Dec 2026

## Decision

Mobile-money payments go through **Snippe** (API docs version 2026-01-25, https://docs.snippe.sh/docs/2026-01-25), behind a `PaymentProvider` adapter interface so the provider can be replaced.

The integration moves from Release 2 into **Phase 4, Step 4.4** (split tender and mobile-money claims).

### Flow

1. The cashier selects mobile money; the API creates the payment with `POST /v1/payments` (payment type `mobile`), which sends a USSD push to the customer's phone.
2. The tender stays **Unverified** (spec §10.2 state `pending`) until one of:
   - a webhook whose signature verifies (below), or
   - a status check `GET /v1/payments/{reference}` that returns `completed`.
3. `failed`, `voided` and `expired` mark the tender failed; the cashier takes another tender. Nothing else confirms a payment: a typed reference stays a claim (non-negotiable 10, AC-25).

### Rules for the integration

| Topic | Rule |
| --- | --- |
| Webhook signature | `X-Webhook-Signature` = hex HMAC-SHA256 with the signing key over `"{X-Webhook-Timestamp}.{raw body}"`. Verify against the raw bytes before parsing; compare in constant time. |
| Replay window | Reject webhooks whose timestamp is more than 5 minutes old. Snippe recommends this; we enforce it. |
| Duplicate webhooks | Deduplicate by the event `id`. Snippe retries up to 5 times, so duplicates are normal. Pin the webhook payload version to 2026-01-25: the legacy 2026-01-01 payload has no event `id`. |
| Idempotency | Every create request sends `Idempotency-Key` (at most 30 characters; valid 24 hours). Derive it deterministically from the sale event id, the tender line and the attempt number. A UUIDv7 is 36 characters, so it cannot be used as it is: for example base64url of its 16 bytes (22 characters) plus the tender line and attempt. The exact format is fixed in Step 4.4 with tests. |
| Amounts | TZS only, whole shillings, minimum 500. Below 500, mobile money is not offered for that tender. |
| Rate limit | 60 requests per minute. All calls to Snippe go through the job queue (pg-boss, ADR 0001) with backoff on `429`, never directly from a request handler in a loop. |
| Refunds | Not available through the API. Refunds of mobile-money sales are recorded as cash or manual refunds and need approval (AC-27 audit: actor, reason, time). |
| Expiry | The docs give both 4 hours and 1 hour. Do not rely on either: poll the status of pending payments and treat `expired` from Snippe as final. |
| Secrets | The API key is scoped to `collection:create` and `collection:read` only. It lives in server configuration, never in POS code, never in logs, never in error messages. The webhook signing key is handled the same way. |

## Reason

Snippe is licensed, and it has been used in production on another project, so its behaviour is known. Moving the integration into Phase 4 means the pilot can take mobile money with real confirmation instead of manual reference checks.

## Rules out

- Confirming a mobile-money tender from a typed reference, an SMS screenshot or the customer's word.
- Calling the payment provider from the POS or the browser.
- Disbursement scopes (`disbursement:*`) on the API key.
- Refunds back to the customer's mobile wallet through the system in Release 1.

## Consequences

- Phase 4 gains a dependency on pg-boss (planned in ADR 0001) and a public HTTPS webhook endpoint on the API.
- Offline sales (Phase 5) cannot take a confirmed mobile-money tender; offline, mobile money is at most an Unverified claim to be confirmed after sync.

## Amendment, 7 Dec 2026: collection back in Release 2

The Step 1.9 re-plan moved Snippe collection back to Release 2 so the pilot can go live on 17 May 2027 instead of 7 June. Everything above still applies when it is built. Until then:

- A mobile-money tender is a typed reference and stays **Unverified** (non-negotiable 10, AC-25).
- A manager may mark it **Manually reconciled** after checking the merchant statement, with a reason, audited. This is spec §10.2's "manually reconciled" state, never shown as Verified.
- The pilot therefore does not have provider confirmation. The Reason above ("real confirmation instead of manual reference checks") applies from Release 2.
- pg-boss and the public webhook endpoint are no longer Phase 4 dependencies.

## Open

- [ ] Sandbox: the docs do not describe one (only `https://api.snippe.sh`). Confirm with Snippe how to test without real money.
- [ ] Confirm the payment expiry time with Snippe (4 hours or 1 hour).
