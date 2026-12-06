-- 0017 — Audit service: keyed hash chain and checkpoints (Phase 1 Step 1.7, spec §14.3, AC-27)
--
-- Decided 6 Dec 2026 (a/a/a/a):
-- * New records are hashed with HMAC-SHA-256 under a server key the database does not hold
--   (AUDIT_HMAC_KEY), so someone who can write to the database but lacks the key cannot rewrite the
--   chain and recompute it. hash_key_id names the key (a fingerprint, never the key). Records written
--   before this migration keep plain SHA-256: hash_key_id 'sha256'. The verifier refuses a plain record
--   after a keyed one (a downgrade).
-- * terminal_id and correlation_id (the request id) are filled in and covered by the keyed hash.
-- * audit_checkpoints records the chain head (position and hash) at a moment; a later chain that is
--   shorter, or differs at a checkpoint, is reported. The head hash is also printed by the verify
--   command so it can be kept outside the database.

-- Existing rows get 'sha256' from the default (ALTER does not fire the append-only trigger); new rows
-- must name their key.
alter table audit_events add column hash_key_id text not null default 'sha256';
alter table audit_events alter column hash_key_id drop default;

-- New records are keyed: a plain-SHA record can no longer be inserted (the verifier also catches one
-- inserted with triggers disabled).
create function audit_events_keyed() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if new.hash_key_id = 'sha256' or length(new.hash_key_id) < 8 then
    raise exception 'audit records are keyed: hash_key_id must name an HMAC key' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger audit_events_keyed before insert on audit_events
  for each row execute function audit_events_keyed();

-- ---------------------------------------------------------------- checkpoints
create table audit_checkpoints (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  chain_position bigint not null check (chain_position >= 0),
  record_hash text not null,
  recorded_at timestamptz not null default now(),
  -- Null when the verify command recorded it.
  recorded_by uuid references users(id)
);
create index on audit_checkpoints (organization_id, chain_position);

alter table audit_checkpoints enable row level security;
alter table audit_checkpoints force row level security;
create policy tenant_isolation on audit_checkpoints
  using (organization_id = app_current_org()) with check (organization_id = app_current_org());

revoke all on audit_checkpoints from hola_app;
grant select on audit_checkpoints to hola_app;
grant insert (organization_id, chain_position, record_hash, recorded_by) on audit_checkpoints to hola_app;

create trigger audit_checkpoints_append_only
  before update or delete on audit_checkpoints
  for each row execute function forbid_mutation();
create trigger audit_checkpoints_no_truncate
  before truncate on audit_checkpoints
  for each statement execute function forbid_mutation();

-- A checkpoint names a record that exists in the same organization's chain, with that hash.
create function audit_checkpoint_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if new.recorded_by is not null and not exists (
       select 1 from public.users u where u.id = new.recorded_by and u.organization_id = new.organization_id) then
    raise exception 'User belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if new.chain_position > 0 and not exists (
       select 1 from public.audit_events e
       where e.organization_id = new.organization_id and e.chain_position = new.chain_position and e.record_hash = new.record_hash) then
    raise exception 'A checkpoint names an existing audit record and its hash' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger audit_checkpoints_checks before insert on audit_checkpoints
  for each row execute function audit_checkpoint_checks();
