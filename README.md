# Hola Pharmacy OS

Multi-branch pharmacy operating system for Tanzania Mainland: retail pharmacies, ADDOs (Duka la Dawa Muhimu) and wholesale, with central procurement, batch and expiry control, an append-only stock ledger, an offline-first POS, and TRA fiscal and mobile-money integrations.

> Status: initial foundation. See [docs/backlog.md](docs/backlog.md) for what is built and what comes next.

## Repository layout

```
apps/
  api/            Fastify API — one module per domain in src/modules
  web/            Back office (React + Vite)
  pos/            Counter POS (React + Vite PWA, Dexie offline outbox)
  print-agent/    Go service on each counter PC for receipt and label printers
packages/
  domain/         Types, TZS money, UUIDv7 ids, versioned offline event schemas
  rules/          Business rules shared by POS and API (premises gate, eligibility, FEFO, UoM…)
  db/             PostgreSQL migrations (source of truth), Drizzle schema, migrator
docs/
  spec/           V2.0 specification split per module + V2.1 additions
  decisions/      Architecture decision records
  backlog.md      Phased build plan
CLAUDE.md         Rules and commands for Claude Code
```

## Getting started

Requirements: Node 22, pnpm 10, Docker (for Postgres), Go 1.24 (print agent only).

```bash
pnpm install
cp .env.example .env
pnpm db:up
DATABASE_URL=postgres://hola:hola@localhost:5432/hola pnpm db:migrate
pnpm check
pnpm dev
```

## Working with Claude Code

Start with [docs/guides/README.md](docs/guides/README.md): local setup, the solo workflow, and copy-paste prompts for every phase. Open the folder in VS Code with the Claude Code extension. `CLAUDE.md` gives Claude the stack, commands and non-negotiable rules; `.claude/` holds hooks (typecheck after edits, block edits to committed migrations) and reviewer subagents. Pick the next unticked item in `docs/backlog.md`, ask Claude to plan it against the relevant `docs/spec` file, then build it test-first.

## Important

Medicine classifications and ADDO lists in any seed or test data are fictional until signed by the superintendent pharmacist. This software supports compliance work; it does not grant licences, professional authority or TRA certification.
