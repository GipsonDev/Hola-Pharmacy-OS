-- Step 1.7, security review: a checkpoint at position 0 (an empty chain) must hold the genesis hash, so the
-- table never holds a meaningless head. Otherwise as 0017.
create or replace function audit_checkpoint_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if new.recorded_by is not null and not exists (
       select 1 from public.users u where u.id = new.recorded_by and u.organization_id = new.organization_id) then
    raise exception 'User belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if new.chain_position = 0 then
    if new.record_hash <> repeat('0', 64) then
      raise exception 'A checkpoint of an empty chain holds the genesis hash' using errcode = 'check_violation';
    end if;
  elsif not exists (
       select 1 from public.audit_events e
       where e.organization_id = new.organization_id and e.chain_position = new.chain_position and e.record_hash = new.record_hash) then
    raise exception 'A checkpoint names an existing audit record and its hash' using errcode = 'check_violation';
  end if;
  return new;
end $$;
