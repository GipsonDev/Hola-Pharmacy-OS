# Phase 6 — Hardening, migration & pilot readiness

**Goal:** be safe to go live at the pilot branches.

**ACs covered:** AC-28, AC-29, AC-30 (pilot reports). Then the go-live checklist in `docs/spec/16-deployment-governance.md`.

## Step 6.1 — Security review

```text
Do a security review of the whole repo against docs/spec/12-security-privacy.md:
dependency audit, secrets scan, auth and session settings, rate limiting, CORS,
headers, file upload checks, RLS coverage on every tenant table, logging of
sensitive data (AC-28). Write findings to docs/security-review.md ordered by
severity, then fix the high ones in separate small PRs.
```

**You check:** also book an external penetration test; a solo developer shouldn't be the only security check before handling patient data.

## Step 6.2 — Backup and restore drill

```text
Write the backup and restore runbook for the chosen hosting (docs/runbooks/backup-restore.md):
Postgres point-in-time backups, evidence files, encryption, retention. Then script a
restore drill into a fresh environment and measure time against RPO 15 min / RTO 4 h.
Test: AC-29.
```

**You check:** do the restore drill yourself, timed, and record the result.

## Step 6.3 — Load test

```text
Write a load test (k6 or autocannon — ask before adding) for 50 concurrent terminals
posting sales and syncing, and measure against the V2.1 targets. Report bottlenecks
and propose fixes; don't change behaviour to make numbers look better.
```

## Step 6.4 — Migration tooling and dry run

```text
Build import tools for opening stock (by counted batch and expiry), products, suppliers
and customer balances from the CSV templates found in Phase 0. Every import is a
reviewed document that posts through the posting service with an idempotency key.
Write a dry-run checklist per branch. Tests: re-running an import posts nothing twice.
```

**You check:** run a full dry run for one pilot branch on a copy of production.

## Step 6.5 — Pilot readiness

```text
Prepare the pilot: Kiswahili quick guides for cashier and pharmacist (one page each),
a go-live checklist from docs/spec/16-deployment-governance.md with owners and dates,
a rollback plan, and monitoring alerts (API errors, sync backlog, drift, failed
fiscal/payment jobs). Save under docs/runbooks/.
```

## Gate checklist (pilot go-live)

- [ ] External pen test done, high findings fixed
- [ ] Restore drill within RPO/RTO
- [ ] Load test meets targets
- [ ] Migration dry run clean for both pilot branches
- [ ] Fiscal arrangement in place (VFD live or EFD at counters)
- [ ] Superintendent pharmacist and owner sign-offs recorded
