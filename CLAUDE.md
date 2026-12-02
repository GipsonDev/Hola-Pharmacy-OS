# Hola Pharmacy OS — guide for Claude Code

Multi-branch pharmacy platform for Tanzania Mainland: retail pharmacies, ADDOs (Duka la Dawa Muhimu) and wholesale, with central procurement, batch/expiry stock ledger, offline POS, and TRA/payment integrations. The spec is in `docs/spec/` (start with `docs/spec/README.md`). The build plan is `docs/backlog.md`; the step-by-step prompts for each phase are in `docs/guides/`. The developer works solo and reviews every PR: keep each PR to one guide step.

## Stack (decided — see docs/decisions/0001-stack.md)

- TypeScript everywhere, pnpm + Turborepo monorepo, Node 22
- `apps/api` Fastify, one folder per domain under `src/modules/<domain>` (routes.ts, service.ts, store/repository)
- `apps/web` back office: React + Vite. `apps/pos` counter: React + Vite PWA, Dexie (IndexedDB) offline store
- `packages/rules` pure business rules shared by POS and API. `packages/domain` types, money, ids, Zod event schemas
- `packages/db` PostgreSQL. SQL migrations in `packages/db/migrations` are the source of truth; `src/schema.ts` (Drizzle) mirrors them
- `apps/print-agent` Go, localhost-only service for ESC/POS and ZPL printers

## Commands

```bash
pnpm install
pnpm check                      # typecheck + unit tests, all packages
pnpm --filter @hola/rules test  # one package
pnpm db:up && pnpm db:migrate   # local Postgres (Docker) + migrations
DATABASE_URL=... pnpm --filter @hola/db test:db   # ledger/RLS tests against real Postgres
pnpm --filter @hola/api dev     # API on :3001
pnpm --filter @hola/web dev     # back office on :5173
pnpm --filter @hola/pos dev     # POS on :5174
(cd apps/print-agent && go test ./...)
```

To inspect the database, use `psql "$DATABASE_URL"` with read-only queries. Never run DDL by hand: write a migration.

## Non-negotiables (from the spec — never trade these for convenience)

1. **The stock ledger is append-only.** Never UPDATE or DELETE `inventory_movements`; correct with a linked reversal movement. Balances are a projection rebuilt from movements (`stock_balance_drift` must stay empty).
2. **Money is whole TZS in integers** (`bigint` in SQL, safe integers in TS). Never floating point.
3. **Timestamps are UTC** (`timestamptz`); display in Africa/Dar_es_Salaam.
4. **Every tenant query runs through `withTenant()`** so row-level security applies. The organization comes from the authenticated session, never from the request body or URL.
5. **Permissions are checked in the API**, not just hidden in the UI. Staff roles are locked to assigned premises (`canUsePremises`).
6. **App role ≠ professional authority.** Dispensing and prescription approval need a verified credential, not a role label.
7. **Eligibility before stock.** A product is saleable only if the active approved rule version permits the premises category; then check batch eligibility (not expired, recalled, quarantined); then FEFO.
8. **Premises gate.** No sale at a premises unless licence verified, PIC named, verified credential assigned, selling enabled (`premisesActivationIssues`). Checked at the counter AND on sync replay.
9. **Every mutation has an idempotency key.** Replaying the same event returns the original outcome and posts nothing twice.
10. **Never fake confirmation.** A typed mobile-money reference is a claim, not a payment. Never invent fiscal numbers or label a receipt as a TRA fiscal receipt unless the fiscal adapter confirmed it.
11. **Never silently discard an offline event.** Outcomes: accepted, accepted_with_exception, rejected, review_required.
12. **Patient data is minimal.** Use pseudonymous references; never log prescription details, passwords or payment secrets.

## Working rules

- **Never edit an applied migration.** Add `packages/db/migrations/NNNN_description.sql`, then update `src/schema.ts`. The migrator refuses edited files.
- **Business rules go in `packages/rules`** as pure functions with tests, so POS and API share them. No rule logic duplicated in components or routes.
- **Plan first** for anything touching the ledger, sync, auth or migrations: propose files and schema, wait for approval.
- **Tests first** for rules and ledger work: write the failing test from the acceptance criterion (`docs/spec/15-acceptance-criteria.md`, AC-xx) and cite the AC id in the test name.
- **Definition of done:** `pnpm check` passes, DB tests pass if the schema changed, the relevant spec file is updated if behaviour changed, user-facing strings exist in English and Kiswahili.
- Keep modules separate: a module never reads another module's tables directly; call its service.
- Medicine classifications and ADDO lists in seed data are **fictional demo data** unless the superintendent pharmacist has signed them. Label them so.
- Ask before adding a dependency. Prefer the platform and existing packages.

## Reviewers

Before opening a PR that touches the ledger, sync, auth, tenant scoping or permissions, run the `ledger-security-reviewer` subagent. For medicine rules, dispensing or premises activation, run `compliance-reviewer`.
