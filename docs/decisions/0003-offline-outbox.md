# 0003 — Offline sale outbox

Status: Accepted, 30 Nov 2026

## Decision

The POS commits each sale as an immutable `sale.committed` event (versioned Zod schema in `packages/domain/src/events.ts`) in one IndexedDB transaction that also advances the terminal's sequence number. A sync loop posts pending events to `POST /v1/sync/events`. The server:

1. returns the stored outcome for an event id it has seen (idempotent replay),
2. flags sequence gaps as `accepted_with_exception`,
3. re-checks the premises gate, eligibility, batch and stock with the shared rules,
4. records one of `accepted`, `accepted_with_exception`, `rejected`, `review_required` — never drops an event.

## Consequences

- Terminal stock is a cached snapshot; only the server ledger is authoritative.
- Offline permissions follow spec §11.3: ordinary sales only; prescription/restricted medicines blocked offline.
- Schema versions are additive; old events must still replay after upgrades.
