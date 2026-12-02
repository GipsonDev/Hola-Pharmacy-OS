# Guides: building Hola Pharmacy OS solo with Claude Code

You are the only developer and the only reviewer. Claude Code writes the code; you decide, review and test. These guides give you the order of work and a ready prompt for every step.

| Guide | Use it |
| --- | --- |
| [00-local-setup.md](00-local-setup.md) | Once, to set up your machine (Docker, Node, pnpm, Go, VS Code, Claude Code) |
| [01-solo-workflow.md](01-solo-workflow.md) | Every session: the loop, the standard prompts, your review checklist |
| [phase-0-discovery.md](phase-0-discovery.md) | Decisions, hardware test, user tests, data sizing |
| [phase-1-foundation.md](phase-1-foundation.md) | Auth, repositories, premises, people, credentials, audit, back-office shell |
| [phase-2-catalogue-ledger.md](phase-2-catalogue-ledger.md) | Products, packs, rule versions, prices, tax codes, batches, posting, counts |
| [phase-3-procurement-transfers.md](phase-3-procurement-transfers.md) | Suppliers, POs, receiving, payables, transfers, labels, recalls, cold chain |
| [phase-4-pos-dispensing.md](phase-4-pos-dispensing.md) | Counter sale, prescriptions, sales history, returns, split tender with Snippe mobile money, shifts |
| [phase-5-offline-sync.md](phase-5-offline-sync.md) | Terminal cache, sync loop, Sync Centre, server replay, offline login, Playwright |
| [phase-6-hardening.md](phase-6-hardening.md) | Security, backup/restore, load test, migration dry run, pilot readiness |
| [release-2.md](release-2.md) | Wholesale, payment reconciliation, TRA VFD, accounting export, dashboards |

## How the phase guides work

Each phase guide has:

- **Before you start** — what must already be true (decisions, previous gate).
- **Steps** — one per backlog item, in build order. Each step has a prompt to paste into Claude Code and a **You check** list for your review.
- **Gate** — what must pass before you move to the next phase.

Paste one step per Claude Code session (or one per day for big steps). Start a fresh session (`/clear`) between steps so context stays focused. When a step is merged, tick it in `docs/backlog.md`.

## Working solo: what changes

- **Your review is the only human check**, so the reviewer subagents matter more. Never skip them on ledger, sync, auth or compliance work.
- **Small pull requests.** One step = one branch = one PR you can review in under 30 minutes. If a step grows, ask Claude to split it.
- **Timeline.** The roadmap's dates assumed 2–3 people. Working alone, expect the build phases to take longer; re-plan the pilot date after Phase 1 using your real pace (see the end of Phase 1).
- **Pharmacist sign-off still needs a pharmacist.** Rule versions, ADDO lists and dispensing screens need the superintendent pharmacist's review even though you build alone.
