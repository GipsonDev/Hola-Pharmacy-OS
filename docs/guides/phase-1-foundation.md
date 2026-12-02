# Phase 1 — Foundation

**Goal:** real sign-in, a Postgres-backed API, and the organization → premises → people → credentials structure with audit, so later phases build on real data instead of fakes.

**ACs covered:** AC-01, AC-02, AC-03, AC-04, AC-27 (audit part).

## Before you start

- Gate G1 passed. Hosting and the auth approach don't need to be final, but the pilot premises do.

## Step 1.1 — Authentication decision and design (no code)

```text
Plan authentication for Hola Pharmacy OS. Read docs/spec/03-roles-access.md,
09-offline-sync.md (terminal auth), 12-security-privacy.md and docs/decisions/0001-stack.md.
Compare 2–3 self-hosted options that work with Fastify and Postgres (check current
versions and maintenance on npm). Cover: password + MFA for Owner/GM, sessions,
device enrolment for POS terminals, offline login tokens with expiry, revocation.
Write docs/decisions/0004-authentication.md with a recommendation. No code yet.
```

**You check:** the recommendation is maintained, self-hosted, and handles terminal revocation. Approve or ask for changes.

## Step 1.2 — Implement authentication

```text
Implement authentication per docs/decisions/0004-authentication.md.
Plan first and wait for approval. Requirements:
- new migration for auth tables (never edit 0001); RLS on anything tenant-scoped
- login, logout, session check, MFA for Owner and General Manager
- a Fastify hook that resolves the caller (organization, user, roles, assigned premises)
  from the session; routes never read organization id from the body
- terminal enrolment endpoint that issues a device credential; revocation
- the API connects to Postgres as a non-superuser role (add the role setup to docs)
Tests first: AC-01 (cross-tenant access refused), AC-02 (premises from payload ignored).
Run ledger-security-reviewer before the PR.
```

**You check:** try logging in, wrong password lockout, MFA, and calling an API route with another org's id in the body.

## Step 1.3 — Postgres repositories and real sync store

```text
Replace the in-memory sync store in apps/api with a Postgres repository using
offline_sync_events, inside withTenant(). Wire the sync route's Caller to the
real session from Step 1.2 and load premises/credentials from the database.
Keep the existing sync tests passing and add a DB test for idempotent replay
across API restarts (AC-18). Run ledger-security-reviewer.
```

**You check:** restart the API between two identical sync posts; the second returns `duplicate: true`.

## Step 1.4 — Organization, legal entities, premises, warehouses, locations

```text
Build the organization module (API + back-office screens) per
docs/spec/02-organization-premises.md: legal entities, premises (category,
licence evidence, PIC, selling flag off by default), warehouses, stock locations.
Every change writes an audit record. Owner/GM only for edits; staff see only
their assigned premises. Plan first. Tests: AC-01, AC-02, and "warehouse cannot
be a selling premises". English and Kiswahili labels.
```

**You check:** create a premises; confirm it starts with selling disabled and appears only for assigned staff.

## Step 1.5 — Users, roles and professional credentials

```text
Build the people module per docs/spec/03-roles-access.md and 01-regulatory.md §3.3:
users, role assignments per premises with effective dates, professional
credentials with evidence upload (store files in S3-compatible storage; local
folder in dev), verification status and expiry. App role and credential stay
separate. Plan first. Tests: AC-04 (cashier cannot approve dispensing; expired
credential blocks dependent actions). Run compliance-reviewer.
```

**You check:** a Cashier cannot see the credential approval screen; an expired credential shows as blocking.

## Step 1.6 — Premises activation and Compliance Register

```text
Build the premises activation flow using premisesActivationIssues from
packages/rules: a readiness checklist screen (licence verified, PIC, verified
credential, selling enabled) with links to fix each item, and a Compliance
Register of obligations with due dates. Selling can only be enabled when the
other three are ready, and only by Owner/GM after a pharmacist has verified.
Tests: AC-03. Run compliance-reviewer.
```

**You check:** try to enable selling on a premises with pending licence evidence; it must refuse with the reasons.

## Step 1.7 — Audit service

```text
Implement the audit service: append-only audit_events with the hash chain
(previous_hash, record_hash), written in the same transaction as the change it
records, plus a verification command that walks the chain and reports breaks.
Expose an audit log screen with filters (actor, premises, action, date).
Tests: AC-14 style append-only test for audit_events, chain verification
detects a tampered row (test with a superuser-inserted fake), AC-27.
Run ledger-security-reviewer.
```

## Step 1.8 — Back-office shell

```text
Set up the back-office shell in apps/web: TanStack Router, Tailwind + shadcn/ui
(ask before adding each dependency), sign-in page, layout with premises scope
selector (locked for staff roles), English/Kiswahili switch, and the screens from
steps 1.4–1.7 placed in navigation. Keep counter copy short. Use the Figma Make
prototype only as a visual reference.
```

**You check:** navigation works at laptop and tablet widths; language switch changes every visible string.

## Step 1.9 — Re-plan with your real pace

```text
Look at the git history and merged PRs since Phase 1 started. Estimate my pace per
step, then update the dates in docs/backlog.md for Phases 2–6 assuming I work solo
at that pace. Show the new pilot go-live date and what we could move to Release 2
to keep an earlier date.
```

## Gate checklist

- [ ] AC-01, AC-02, AC-03, AC-04 tests pass in CI
- [ ] Sign-in with MFA works; terminals can be enrolled and revoked
- [ ] Audit chain verification passes on a clean database
- [ ] Backlog dates updated for solo pace
