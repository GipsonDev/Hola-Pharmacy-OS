-- Phase 2 Step 2.4 PR B: the nightly ledger check (spec §7.4; AC-14), decided 14 Dec 2026.
--
-- A command run from cron or a systemd timer (apps/api `ledger:check`; no job queue yet) checks every
-- organization's stock ledger: balances that differ from the sum of their movements (stock_balance_drift) and
-- balances below zero (negative_stock_exceptions). It runs per organization through withTenant(), as a role
-- without BYPASSRLS, so each check sees one organization's rows only, and records each run here.
--
-- To know which organizations to check without bypassing row-level security, the jobs' own login role is a
-- member of hola_jobs, which may call ledger_check_organizations(): organization ids, nothing else. The API's
-- role is not a member, so the API cannot list other organizations. Only hola_jobs records runs, at the server's
-- time; the API may only read them.

do $$
begin
  if not exists (select from pg_roles where rolname = 'hola_jobs') then
    create role hola_jobs nologin nosuperuser nobypassrls;
  end if;
end $$;

-- Every check of one organization's ledger, kept for good (the Owner's home will show the last one; backlog).
create table ledger_check_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  started_at timestamptz not null,
  finished_at timestamptz not null default clock_timestamp(),
  -- ok: no drift, no negative balance; problems: at least one; failed: the check itself could not complete.
  status text not null check (status in ('ok', 'problems', 'failed')),
  drift_count integer check (drift_count >= 0),
  negative_count integer check (negative_count >= 0),
  check (finished_at >= started_at),
  check ((status = 'failed') = (drift_count is null and negative_count is null)),
  check (status <> 'ok' or (drift_count = 0 and negative_count = 0)),
  check (status <> 'problems' or drift_count > 0 or negative_count > 0)
);
create index on ledger_check_runs (organization_id, started_at desc);

alter table ledger_check_runs enable row level security;
alter table ledger_check_runs force row level security;
create policy tenant_isolation on ledger_check_runs
  using (organization_id = app_current_org()) with check (organization_id = app_current_org());
create trigger ledger_check_runs_append_only before update or delete on ledger_check_runs
  for each row execute function forbid_mutation();
create trigger ledger_check_runs_no_truncate before truncate on ledger_check_runs
  for each statement execute function forbid_mutation();

-- A run ends when the server records it: no caller can date one in the future, where it would always look like
-- the latest run and hide real problems (security review of PR B, M1).
create function ledger_check_runs_server_time() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.finished_at := clock_timestamp();
  if new.started_at > new.finished_at then
    raise exception 'A ledger check cannot start after it finishes' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger ledger_check_runs_server_time before insert on ledger_check_runs
  for each row execute function ledger_check_runs_server_time();

-- Only the jobs record runs; the API (and so the Owner's screen) only reads them. Row-level security applies to
-- the jobs role too.
revoke all on ledger_check_runs from hola_app;
grant select on ledger_check_runs to hola_app;
grant insert on ledger_check_runs to hola_jobs;

-- The organizations to check: ids only. Runs as its owner (it must see every organization); only hola_jobs may call it.
create function ledger_check_organizations() returns setof uuid
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select o.id from public.organizations o order by o.id
$$;
revoke all on function ledger_check_organizations() from public;
grant execute on function ledger_check_organizations() to hola_jobs;
