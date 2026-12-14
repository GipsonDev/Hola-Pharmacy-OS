# Nightly ledger check

The stock ledger's balances are a projection of its movements (spec §7.1). Every night a command checks, for every organization, that each balance still equals the sum of its movements (`stock_balance_drift`) and that no balance is below zero (`negative_stock_exceptions`, spec §7.4). Decided 14 Dec 2026, Phase 2 Step 2.4 PR B.

## What it does

- Lists the organizations with `ledger_check_organizations()`: ids only, callable only by the `hola_jobs` group (migration 0024).
- Checks each organization through `withTenant()`, as a role without BYPASSRLS, so each check sees that organization's rows only.
- Records each check in `ledger_check_runs`: `ok`, `problems` (with the drift and negative counts) or `failed`. Rows are never changed or deleted.
- Prints one JSON line per event. Errors go to stderr, the rest to stdout. Lines carry ids and counts only, never stock details.
- Exits with `0` when all is ok, `1` when any organization has problems, and `2` when a check failed or the job is misconfigured.
- Refuses to run (exit 2, `ledger_check_misconfigured`, nothing checked) unless it is connected as the jobs' role: not superuser, not BYPASSRLS, a member of `hola_jobs`. It also refuses when the database lists no organization at all (wrong database or role).

## Setup (once per environment)

1. Set `JOBS_DATABASE_URL` to a login role of its own. Never use the migration owner or the API's role. The password must be at least 12 printable ASCII characters.
2. Run `pnpm db:roles` with `DATABASE_URL` (owner), `API_DATABASE_URL` and `JOBS_DATABASE_URL` set. It creates the jobs role as a member of `hola_app` and `hola_jobs`, with no superuser and no BYPASSRLS. It refuses the API's role.
3. Schedule the command (below), and route a non-zero exit to whoever is on call.

## Run it

```bash
pnpm --filter @hola/api ledger:check              # every organization
pnpm --filter @hola/api ledger:check --org <id>   # one or more named organizations
```

## Schedule with systemd (example)

`/etc/systemd/system/hola-ledger-check.service`:

```ini
[Unit]
Description=Hola Pharmacy OS nightly ledger check
OnFailure=hola-alert@%n.service

[Service]
Type=oneshot
WorkingDirectory=/opt/hola-pharmacy-os
EnvironmentFile=/etc/hola/jobs.env
ExecStart=/usr/bin/pnpm --filter @hola/api ledger:check
```

`/etc/systemd/system/hola-ledger-check.timer`:

```ini
[Unit]
Description=Run the ledger check every night at 02:30 Dar es Salaam time

[Timer]
OnCalendar=*-*-* 02:30:00 Africa/Dar_es_Salaam
Persistent=true

[Install]
WantedBy=timers.target
```

`jobs.env` holds `JOBS_DATABASE_URL` only. `hola-alert@.service` is whatever sends the alert in that environment. With cron, use `30 2 * * *` in the server's time zone and send a non-zero exit to the alert.

## When it reports problems

- **Drift:** a balance differs from its movements. Only the database owner can cause this (the app role cannot write balances), so treat it as an incident. Do not "fix" the balance by hand. Find the cause, and rebuild the projection from the movements with an approved migration or runbook.
- **Negative balance:** expected after an offline sale that sold stock the server did not know about (spec §7.4). Investigate the batch and post an approved correction. Never edit the ledger.
- **Failed:** the check itself could not complete, for example because of a wrong role or the database being down. Nothing was checked for that organization; fix the cause and run it again.

Still to come, before the pilot (backlog): the Owner's back-office home shows the last run and flags it when there has been no run for over 26 hours.
