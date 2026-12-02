# Phase 5 — Offline POS & sync

**Goal:** the counter keeps selling ordinary items through a network outage and nothing is lost, duplicated or silently changed when it reconnects.

**ACs covered:** AC-18 to AC-24. **Gate G3:** all pass on the chosen counter devices, not just in tests.

## Before you start

- Phase 4 gate passed. Offline limits agreed (V2.1 §14: 72 h, cash cap per shift, cache age).

## Step 5.1 — Terminal cache

```text
Build the terminal cache in apps/pos (Dexie, behind TerminalStore): catalogue,
packs, prices, active rule versions, eligible batches for this premises, with a
fetched-at time. Restricted/prescription items are blocked when the cache is older
than the approved age; ordinary items follow the offline policy. Offline mode can
never change roles, classification, prices or premises permission. Tests: AC-20,
AC-21. Run compliance-reviewer.
```

## Step 5.2 — Offline sale and sync loop

```text
Make the POS commit sales to the outbox (dexieTerminalStore.commitSale) whether
online or offline, and add a sync loop: send pending events in sequence order with
backoff, record each outcome, never drop an event. Show a Sync Centre screen with
pending, accepted, exceptions and rejected, and what the cashier should do for each.
Tests: AC-19, AC-23. Run ledger-security-reviewer.
```

## Step 5.3 — Server replay with full checks

```text
Extend processSaleEvent in apps/api to re-check eligibility (using the rule version
in force at occurredAt), batch eligibility and stock, then post through the posting
service. Two terminals selling the last units: post both and raise a negative-stock
reconciliation exception, never overwrite. Tests: AC-18, AC-22, plus a rule version
suspended while the terminal was offline. Run ledger-security-reviewer.
```

## Step 5.4 — Offline login and revocation

```text
Implement offline login tokens per docs/decisions/0004-authentication.md: limited
lifetime, tied to the device and user; revocation takes effect on next reconnect and
blocks further offline sales by that user. Tests: AC-20 plus revoked-token behaviour.
Run ledger-security-reviewer.
```

## Step 5.5 — Playwright resilience tests

```text
Using the Playwright MCP server, write end-to-end tests for the POS: browser
restart mid-shift (AC-19), power cut during checkout via forced page kill (AC-24),
72 simulated hours offline with 2,000 sales then reconnect within 10 minutes,
duplicate submission (AC-18). Add them to CI as a separate job.
```

**You check:** pull the network cable on your real counter device, sell 20 items, plug it back in, and confirm the Sync Centre shows all 20 accepted.

## Gate G3 checklist

- [ ] AC-18 to AC-24 pass in CI and on the real device
- [ ] Sync of a 2,000-event backlog meets the target
