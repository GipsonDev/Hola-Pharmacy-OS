# 0002 — SQL-first migrations and database-enforced invariants

Status: Accepted, 30 Nov 2026

## Decision

Schema changes are hand-written SQL files in `packages/db/migrations`, applied in order by `packages/db/src/migrate.ts`, which records a checksum and refuses a migration edited after it was applied. `packages/db/src/schema.ts` mirrors the SQL for typed queries.

These invariants live in the database, not only in application code:

- `inventory_movements` and `audit_events` reject UPDATE, DELETE and TRUNCATE.
- `stock_balances` is maintained by a trigger from movements; `stock_balance_drift` lists any disagreement and must be empty.
- Every tenant table has `organization_id`, row-level security is enabled and forced, and the policy compares with `app.organization_id` set per transaction by `withTenant()`.
- `(organization_id, idempotency_key, batch_id, location_id)` is unique on movements, so a replayed event cannot post twice.

## Consequences

- The API must connect as a role without `BYPASSRLS` and must not be a superuser.
- Reviews of migrations need SQL knowledge; the `ledger-security-reviewer` subagent checks them.
