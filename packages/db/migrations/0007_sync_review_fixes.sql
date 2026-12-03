-- 0007 — Fixes from the security review of Step 1.3
--
-- * An event whose id was already used by a DIFFERENT event (other terminal, sequence or
--   content) must never be answered as a duplicate and dropped (non-negotiable 11): it is kept
--   here and sent to review.
-- * The status history's first row records when the account was really created (server clock),
--   so a backdated users.created_at cannot make a new user look "Active" in the past.

create table offline_sync_conflicts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  event_id uuid not null,
  terminal_id uuid not null references terminals(id),
  sequence bigint not null,
  payload jsonb not null,
  reason text not null,
  synced_by_user_id uuid not null references users(id),
  received_at timestamptz not null default now()
);
create index on offline_sync_conflicts (organization_id, event_id);
alter table offline_sync_conflicts enable row level security;
alter table offline_sync_conflicts force row level security;
create policy tenant_isolation on offline_sync_conflicts
  using (organization_id = app_current_org()) with check (organization_id = app_current_org());
-- Kept, never changed or removed by the API.
revoke all on offline_sync_conflicts from hola_app;
grant select, insert on offline_sync_conflicts to hola_app;

create or replace function record_user_status() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'INSERT' then
    -- now(), not new.created_at: the caller chooses created_at, the server clock does not lie.
    insert into public.user_status_changes (organization_id, user_id, status, changed_at)
    values (new.organization_id, new.id, new.status, now());
  elsif new.status is distinct from old.status then
    insert into public.user_status_changes (organization_id, user_id, status, changed_at)
    values (new.organization_id, new.id, new.status, now());
  end if;
  return new;
end $$;
revoke execute on function record_user_status() from public;
