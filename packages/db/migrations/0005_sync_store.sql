-- 0005 — Postgres sync store (Phase 1 Step 1.3) and user status history
--
-- offline_sync_events predates terminals and is empty everywhere, so it is reshaped here:
-- * event ids are unique per organization, not globally;
-- * terminal_id is the enrolled terminal (uuid, references terminals);
-- * (terminal, sequence) is NOT unique: a reused sequence is a fact to review ("terminal data
--   reset?"), and every event must be kept, never refused by a constraint;
-- * each row records who made the sale (actor_user_id, from the event) and who synced it
--   (synced_by_user_id, the signed-in user);
-- * rows are claimed as 'pending' and decided in the same transaction; a decided outcome never
--   changes (resolving reviews comes with the review queue in Phase 5).

alter table offline_sync_events drop constraint offline_sync_events_pkey;
alter table offline_sync_events drop constraint offline_sync_events_terminal_id_sequence_key;
alter table offline_sync_events drop constraint offline_sync_events_status_check;

alter table offline_sync_events alter column terminal_id type uuid using terminal_id::uuid;
alter table offline_sync_events add constraint offline_sync_events_terminal_fkey foreign key (terminal_id) references terminals(id);
alter table offline_sync_events add primary key (organization_id, event_id);
alter table offline_sync_events
  -- As claimed by the event; checked, not trusted, so no foreign keys that could turn a bad event into an error.
  add column premises_id uuid not null,
  add column actor_user_id uuid not null,
  add column occurred_at timestamptz not null,
  add column synced_by_user_id uuid not null references users(id);
alter table offline_sync_events add constraint offline_sync_events_status_check
  check (status in ('pending', 'accepted', 'accepted_with_exception', 'rejected', 'review_required'));
create index on offline_sync_events (organization_id, terminal_id, sequence);

-- The API may record and decide events; nothing else.
revoke update on offline_sync_events from hola_app;
grant update (status, outcome) on offline_sync_events to hola_app;

create function sync_event_decided_once() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if old.status <> 'pending' then
    raise exception 'A sync event''s outcome is decided once' using errcode = 'check_violation';
  end if;
  if new.status = 'pending' then
    raise exception 'A sync event is decided from pending to an outcome' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger offline_sync_events_decided_once
  before update on offline_sync_events
  for each row execute function sync_event_decided_once();

-- ---------------------------------------------------------------- user status history
-- "Was the actor suspended when the sale happened?" needs the status at a past instant.
create table user_status_changes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  status text not null check (status in ('Active', 'Suspended')),
  changed_at timestamptz not null default now()
);
create index on user_status_changes (user_id, changed_at);
alter table user_status_changes enable row level security;
alter table user_status_changes force row level security;
create policy tenant_isolation on user_status_changes
  using (organization_id = app_current_org()) with check (organization_id = app_current_org());
-- Written only by the trigger below; the API may read it.
grant select on user_status_changes to hola_app;

create function record_user_status() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.user_status_changes (organization_id, user_id, status, changed_at)
    values (new.organization_id, new.id, new.status, new.created_at);
  elsif new.status is distinct from old.status then
    insert into public.user_status_changes (organization_id, user_id, status, changed_at)
    values (new.organization_id, new.id, new.status, now());
  end if;
  return new;
end $$;
revoke execute on function record_user_status() from public;
create trigger users_status_history
  after insert or update of status on users
  for each row execute function record_user_status();

-- Existing users: their current status, from when they were created (best available).
insert into user_status_changes (organization_id, user_id, status, changed_at)
select organization_id, id, status, created_at from users;

-- ---------------------------------------------------------------- enrolment codes (review of PR C)
-- A code may only be issued for a pending terminal of the same organization, for at most
-- 15 minutes (one minute of slack for clock differences), whoever inserts it.
create function enrolment_code_issue_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if not exists (select 1 from public.terminals t
                 where t.id = new.terminal_id and t.organization_id = new.organization_id and t.status = 'pending') then
    raise exception 'An enrolment code is only for a pending terminal of the same organization'
      using errcode = 'check_violation';
  end if;
  if new.expires_at > now() + interval '16 minutes' then
    raise exception 'An enrolment code lives at most 15 minutes' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger terminal_enrolment_codes_issue_checks
  before insert on terminal_enrolment_codes
  for each row execute function enrolment_code_issue_checks();

-- Belt and braces: redeeming also requires the code and the terminal to share an organization.
create or replace function app_redeem_enrolment(p_code_hash text, p_public_key jsonb)
returns table (terminal_id uuid, organization_id uuid, premises_id uuid)
language sql
volatile
security definer
set search_path = pg_catalog, public, auth
as $$
  with code as (
    update public.terminal_enrolment_codes c
    set used_at = now()
    where c.code_hash = p_code_hash and c.used_at is null and c.expires_at > now()
    returning c.terminal_id, c.organization_id
  )
  update public.terminals t
  set public_key = p_public_key, status = 'active', enrolled_at = now()
  from code
  where t.id = code.terminal_id and t.organization_id = code.organization_id and t.status = 'pending'
  returning t.id, t.organization_id, t.premises_id
$$;
