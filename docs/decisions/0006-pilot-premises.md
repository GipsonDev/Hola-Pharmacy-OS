# 0006 — Pilot premises

Status: Accepted, 2 Dec 2026

## Decision

Release 1 pilots at two premises:

| Premises | Category |
| --- | --- |
| Hola Pharmacy, Dar es Salaam branch | Retail Pharmacy |
| Mbeya DLDM | ADDO (Duka la Dawa Muhimu) |

The warehouse is **not** in the pilot.

## Reason

One retail pharmacy and one ADDO cover both rule sets the counter must enforce (V2.1 §1). The warehouse's authorisation is not confirmed, and the system must not run regulated operations at premises without a verified licence (non-negotiable 8, AC-03).

## Rules out

- Warehouse receiving, storage and dispatch in the pilot. Pilot stock is received directly at the two branches.
- Transfers from the warehouse to branches during the pilot. Branch-to-branch transfers remain in scope.

## Consequences

- Seed data, premises activation (Phase 1) and the migration dry runs (Phase 6) cover these two premises only.
- Revisit once the warehouse's authorisation is confirmed; adding it is a new decision, not an edit to this one.
