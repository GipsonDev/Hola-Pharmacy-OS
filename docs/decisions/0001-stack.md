# 0001 — Technology stack

Status: Accepted, 30 Nov 2026

## Decision

| Layer | Choice |
| --- | --- |
| Language | TypeScript everywhere |
| Repository | pnpm + Turborepo monorepo |
| Back office | React + Vite SPA (Tailwind, shadcn/ui, TanStack Router and Query to be added with the first screens) |
| Counter POS | Separate React + Vite PWA sharing UI and rules packages |
| Offline storage | Dexie over IndexedDB, behind the `TerminalStore` interface |
| Sync | Custom event outbox (spec §11), not a row-replication engine |
| API | Fastify, REST + OpenAPI, Zod schemas, one module folder per domain |
| Database | PostgreSQL with row-level security and append-only ledger triggers |
| DB access | Drizzle ORM; SQL migrations are the source of truth |
| Jobs | Scheduled commands run from cron or a systemd timer; pg-boss arrives with the first queue that needs it (see note) |
| Auth | Self-hosted library (e.g. Better Auth) + device tokens — to be confirmed in Phase 1 |
| Printing | Go print agent on localhost |
| Testing | Vitest, fast-check, Playwright, real Postgres in CI |
| i18n / errors | i18next (English, Kiswahili), Sentry |
| Deployment | Docker, GitHub Actions, managed Postgres, S3-compatible storage |

## Why

- One language lets the medicine and premises rules run identically on the counter and the server.
- A modular monolith fits a 2–3 person team; modules can split later if load demands it.
- The database enforces tenant isolation and the append-only ledger, so an application bug cannot silently break them.
- The spec's offline model (idempotent business events, server-authoritative ledger, conflicts for review) does not fit row-replication sync engines.

## Rejected

- Next.js + Payload (prototype stack): content-management oriented; server rendering complicates an offline-first counter.
- Microservices: too much to operate for the team size.
- Firebase/Supabase as the whole backend: weaker control over ledger rules, custom sync and data residency.
- NestJS: chosen against in favour of plain Fastify for less framework overhead (team decision).
- Native mobile app in V1: the installed PWA covers tablets and phones.
- Postgres MCP server for Claude Code: the reference server is archived and unmaintained; use `psql` with read-only queries instead.

## Note, 14 Dec 2026 (Phase 2 Step 2.4 PR B)

The first background job, the nightly ledger check, runs from cron or a systemd timer as a plain command (`pnpm --filter @hola/api ledger:check`, docs/operations/ledger-check.md), not from pg-boss. It runs once a night, needs no retries or fan-out, and the timer's failure hook is the alert. pg-boss comes with the first queue that needs one: retries, many jobs, or work triggered by events (for example payment callbacks in Release 2). The job connects as its own login role (`hola_jobs`, migration 0024), never as the owner or the API's role.
