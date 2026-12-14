-- Phase 2 Step 2.5 PR A: batches and opening stock (spec §7.2, §7.5; AC-07, AC-14), decided 14 Dec 2026,
-- provisional until the superintendent pharmacist signs off.
--
-- - A batch's status is organization-wide and moves only as allowed: Available → Quarantined, Suspended,
--   Recalled or Damaged; Quarantined → Available, Recalled or Damaged; Suspended → Available or Recalled; Recalled
--   and Damaged are final (packages/rules batchMoveAllowed). Through the API each change names who made it and
--   why. Unblocking (release, un-suspend) needs the pharmacist in charge (Superintendent / PIC role there and their
--   own valid Pharmacist credential recorded there) at EVERY premises holding stock of the batch, or at some
--   premises if none holds it (non-negotiable 6). Who may block is decided by the API (canChangeBatchStatus).
-- - Every status a batch has had is kept, with who, when and why (stock_batch_status_changes), so sync replay can
--   later judge whether a batch was sellable when a sale happened.
-- - A batch's identity (organization, product, number, expiry) never changes; a new batch starts Available.
-- - Opening stock (owner's review of PR #37): once per batch and location, unless that posting was reversed, and
--   never at a premises after its first sale (post_stock, error HLO01).
-- Errors: HLA01 professional authority missing; HLO01 opening stock not allowed; check_violation for a move the
-- table does not allow; HLT01 tenancy and actor.

alter table stock_batches
  add column created_at timestamptz not null default now(),
  add column created_by uuid references users(id),
  add column status_changed_by uuid references users(id),
  add column status_reason text,
  add column status_changed_at timestamptz;

-- The app creates a batch (its identity only) and changes its status (with who and why); nothing else.
revoke insert, update on stock_batches from hola_app;
grant insert (organization_id, product_id, batch_number, expiry, manufacture_date, created_by) on stock_batches to hola_app;
grant update (status, status_changed_by, status_reason) on stock_batches to hola_app;

-- Every status a batch has had, kept for good. Written only by the trigger below.
create table stock_batch_status_changes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  batch_id uuid not null references stock_batches(id),
  -- null: the batch was created with to_status.
  from_status text,
  to_status text not null,
  changed_by uuid references users(id),
  reason text,
  changed_at timestamptz not null
);
create index on stock_batch_status_changes (organization_id, batch_id, changed_at);
alter table stock_batch_status_changes enable row level security;
alter table stock_batch_status_changes force row level security;
create policy tenant_isolation on stock_batch_status_changes
  using (organization_id = app_current_org()) with check (organization_id = app_current_org());
create trigger stock_batch_status_changes_append_only before update or delete on stock_batch_status_changes
  for each row execute function forbid_mutation();
create trigger stock_batch_status_changes_no_truncate before truncate on stock_batch_status_changes
  for each statement execute function forbid_mutation();
revoke all on stock_batch_status_changes from hola_app;
grant select on stock_batch_status_changes to hola_app;

-- Batches that exist already start their history as they are now.
insert into stock_batch_status_changes (organization_id, batch_id, from_status, to_status, changed_at)
select organization_id, id, null, status, created_at from stock_batches;

create function stock_batch_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  api boolean := public.app_current_org() is not null;
  today date := public.app_business_day();
  actor uuid := new.status_changed_by;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'Available' and api then
      raise exception 'A batch starts Available' using errcode = 'check_violation';
    end if;
    if api and new.created_by is null then
      raise exception 'A new batch names who created it' using errcode = 'check_violation';
    end if;
    if new.created_by is not null and not exists (
         select 1 from public.users u where u.id = new.created_by and u.organization_id = new.organization_id) then
      raise exception 'Creator belongs to another organization' using errcode = 'HLT01';
    end if;
    new.status_changed_by := null;
    new.status_reason := null;
    new.status_changed_at := null;
    return new;
  end if;

  if new.status is not distinct from old.status then
    if new.status_changed_by is distinct from old.status_changed_by or new.status_reason is distinct from old.status_reason then
      raise exception 'Who and why are recorded with a status change only' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if (old.status, new.status) not in (
       ('Available', 'Quarantined'), ('Available', 'Suspended'), ('Available', 'Recalled'), ('Available', 'Damaged'),
       ('Quarantined', 'Available'), ('Quarantined', 'Recalled'), ('Quarantined', 'Damaged'),
       ('Suspended', 'Available'), ('Suspended', 'Recalled')) then
    raise exception 'A batch cannot move from % to %', old.status, new.status using errcode = 'check_violation';
  end if;

  if api then
    -- Known limit, as for range entries (0022): the actor is the status_changed_by the change names; the API
    -- always sets it.
    if actor is null then
      raise exception 'A batch status change names who made it' using errcode = 'check_violation';
    end if;
    if not exists (select 1 from public.users u where u.id = actor and u.organization_id = new.organization_id and u.status = 'Active') then
      raise exception 'The actor must be an active user of this organization' using errcode = 'HLT01';
    end if;
    if new.status_reason is null or length(btrim(new.status_reason)) not between 3 and 200 or length(new.status_reason) > 200 then
      raise exception 'A batch status change needs a reason of 3 to 200 characters' using errcode = 'check_violation';
    end if;
  end if;

  -- Unblocking: the pharmacist in charge at every premises holding stock of the batch (or at some premises).
  if new.status = 'Available' then
    if actor is null then
      raise exception 'Only the pharmacist in charge, with a valid Pharmacist credential there, unblocks a batch' using errcode = 'HLA01';
    end if;
    if exists (
      select 1 from public.stock_balances b join public.stock_locations l on l.id = b.location_id
      where b.batch_id = new.id and b.on_hand > 0 and l.premises_id is not null) then
      if exists (
        select 1 from (select distinct l.premises_id from public.stock_balances b join public.stock_locations l on l.id = b.location_id
                       where b.batch_id = new.id and b.on_hand > 0 and l.premises_id is not null) h
        where not public.range_authorizer_qualifies(actor, new.organization_id, h.premises_id, today)) then
        raise exception 'Only the pharmacist in charge at every premises holding this batch, with a valid Pharmacist credential there, unblocks it'
          using errcode = 'HLA01';
      end if;
    elsif not exists (
      select 1 from public.premises p
      where p.organization_id = new.organization_id and public.range_authorizer_qualifies(actor, new.organization_id, p.id, today)) then
      raise exception 'Only the pharmacist in charge, with a valid Pharmacist credential there, unblocks a batch' using errcode = 'HLA01';
    end if;
  end if;

  new.status_changed_at := clock_timestamp();
  return new;
end $$;
create trigger stock_batches_checks before insert or update on stock_batches
  for each row execute function stock_batch_checks();

-- Writes the history. SECURITY DEFINER: the app role cannot write the history itself.
create function stock_batch_status_history() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.stock_batch_status_changes (organization_id, batch_id, from_status, to_status, changed_by, changed_at)
    values (new.organization_id, new.id, null, new.status, new.created_by, new.created_at);
  elsif new.status is distinct from old.status then
    insert into public.stock_batch_status_changes (organization_id, batch_id, from_status, to_status, changed_by, reason, changed_at)
    values (new.organization_id, new.id, old.status, new.status, new.status_changed_by, new.status_reason,
            coalesce(new.status_changed_at, clock_timestamp()));
  end if;
  return null;
end $$;
create trigger stock_batches_history after insert or update on stock_batches
  for each row execute function stock_batch_status_history();

-- post_stock (migration 0023), with the opening stock rule added after the balances are locked.
create or replace function post_stock(
  p_idempotency_key text,
  p_document_type text,
  p_document_id text,
  p_actor uuid,
  p_reason text,
  p_occurred_at timestamptz,
  p_allow_negative boolean,
  p_lines jsonb
) returns table (posting_id uuid, replayed boolean)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
#variable_conflict use_column
declare
  org uuid := public.app_current_org();
  allow_negative boolean := coalesce(p_allow_negative, false);
  expected_type text;
  lines jsonb := '[]'::jsonb;
  l jsonb;
  q numeric;
  loc uuid;
  bat uuid;
  hash text;
  claimed uuid;
  existing public.stock_postings;
  occurred timestamptz;
  pair record;
  uuid_shape constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if org is null then
    raise exception 'No organization in this session' using errcode = 'HLT01';
  end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 200 then
    raise exception 'A posting needs an idempotency key of 1 to 200 characters' using errcode = 'HLV01';
  end if;
  -- reversal postings are made only by reverse_stock_posting.
  expected_type := case p_document_type
    when 'opening_stock' then 'adjustment'
    when 'purchase_receipt' then 'purchase_receipt'
    when 'adjustment' then 'adjustment'
    when 'quarantine' then 'quarantine'
    when 'release' then 'release'
    when 'sale' then 'sale'
  end;
  if expected_type is null then
    raise exception 'Unknown document type %', p_document_type using errcode = 'HLV01';
  end if;
  if p_document_id is null or length(p_document_id) not between 1 and 200 then
    raise exception 'A posting names its document (1 to 200 characters)' using errcode = 'HLV01';
  end if;
  if p_document_type in ('adjustment', 'quarantine', 'release') and (p_reason is null or length(btrim(p_reason)) not between 3 and 200) then
    raise exception 'A % needs a reason of 3 to 200 characters', p_document_type using errcode = 'HLV01';
  end if;
  if p_reason is not null and (length(btrim(p_reason)) not between 3 and 200 or length(p_reason) > 200) then
    raise exception 'A reason has 3 to 200 characters' using errcode = 'HLV01';
  end if;
  if p_occurred_at is not null then
    if p_document_type <> 'sale' then
      raise exception 'Only a replayed sale names the time it happened; other postings happen now' using errcode = 'HLV01';
    end if;
    if p_occurred_at > clock_timestamp() + interval '5 minutes' then
      raise exception 'A sale cannot have happened in the future' using errcode = 'HLV01';
    end if;
  end if;
  if allow_negative and (p_document_type <> 'sale' or p_occurred_at is null) then
    raise exception 'Only a replayed offline sale may take a balance below zero' using errcode = 'HLV01';
  end if;

  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'A posting has 1 to 500 lines' using errcode = 'HLV01';
  end if;
  for l in select x.value from jsonb_array_elements(p_lines) with ordinality as x(value, n) order by x.n loop
    if jsonb_typeof(l) is distinct from 'object'
       or (select array_agg(k order by k) from jsonb_object_keys(l) as k) is distinct from array['batch_id', 'location_id', 'movement_type', 'quantity']
       or jsonb_typeof(l->'quantity') <> 'number'
       or jsonb_typeof(l->'movement_type') <> 'string'
       or jsonb_typeof(l->'location_id') <> 'string' or (l->>'location_id') !~ uuid_shape
       or jsonb_typeof(l->'batch_id') <> 'string' or (l->>'batch_id') !~ uuid_shape then
      raise exception 'Each line has exactly movement_type, location_id, batch_id and quantity' using errcode = 'HLV01';
    end if;
    q := (l->>'quantity')::numeric;
    if q <> trunc(q) or q = 0 or abs(q) > 2147483647 then
      raise exception 'A quantity is a non-zero whole number of base units' using errcode = 'HLV01';
    end if;
    if l->>'movement_type' <> expected_type then
      raise exception 'A % posting has only % lines', p_document_type, expected_type using errcode = 'HLV01';
    end if;
    -- Direction: receipts and opening stock add; sales take away; adjustments and moves either way.
    if (p_document_type in ('purchase_receipt', 'opening_stock') and q < 0) or (p_document_type = 'sale' and q > 0) then
      raise exception 'A % line has the wrong direction', p_document_type using errcode = 'HLV01';
    end if;
    loc := (l->>'location_id')::uuid;
    bat := (l->>'batch_id')::uuid;
    if not exists (select 1 from public.stock_locations s where s.id = loc and s.organization_id = org)
       or not exists (select 1 from public.stock_batches b where b.id = bat and b.organization_id = org) then
      raise exception 'Movement refers to a location or batch of another organization' using errcode = 'HLT01';
    end if;
    lines := lines || jsonb_build_array(jsonb_build_object('movement_type', expected_type, 'location_id', loc, 'batch_id', bat, 'quantity', q::bigint));
  end loop;
  -- A move between locations neither makes nor loses stock.
  if p_document_type in ('quarantine', 'release') and exists (
    select 1 from jsonb_array_elements(lines) x group by x.value->>'batch_id' having sum((x.value->>'quantity')::bigint) <> 0) then
    raise exception 'A % moves stock: its lines net to zero for each batch', p_document_type using errcode = 'HLV01';
  end if;
  -- ... within one premises or warehouse: stock moves between sites only by transfer (security review of PR A).
  if p_document_type in ('quarantine', 'release') and (
    select count(distinct coalesce(s.premises_id, s.warehouse_id)) from public.stock_locations s
    where s.id in (select (x.value->>'location_id')::uuid from jsonb_array_elements(lines) x)) <> 1 then
    raise exception 'A % stays within one premises or warehouse; use a transfer between sites', p_document_type using errcode = 'HLV01';
  end if;

  hash := encode(sha256(convert_to(jsonb_build_object(
    'document_type', p_document_type, 'document_id', p_document_id, 'actor', p_actor, 'reason', p_reason,
    'occurred_at', extract(epoch from p_occurred_at), 'allow_negative', allow_negative, 'lines', lines)::text, 'UTF8')), 'hex');
  occurred := coalesce(p_occurred_at, clock_timestamp());

  -- A repeat of a posted request is answered first, whatever has changed since (AC-18): the original outcome stands.
  select * into existing from public.stock_postings s where s.organization_id = org and s.idempotency_key = p_idempotency_key;
  if existing.id is not null then
    if existing.request_hash is distinct from hash then
      raise exception 'This idempotency key was already used for a different posting' using errcode = 'HLK01';
    end if;
    return query select existing.id, true;
    return;
  end if;

  if p_occurred_at is not null then
    -- A sale that already happened at a counter (the only posting that names its own time, and the only one that
    -- may go below zero): it must be a sale event the server recorded, with the same key, time and actor, not
    -- rejected, at the premises of every line. Its actor may have been suspended since; sync replay judges the
    -- actor at the time of the sale (decideSale).
    if not exists (
      select 1 from public.offline_sync_events e
      where e.organization_id = org and e.event_id::text = p_idempotency_key and e.event_type = 'sale.committed'
        and e.status <> 'rejected' and e.occurred_at = p_occurred_at and e.actor_user_id = p_actor
        and not exists (select 1 from jsonb_array_elements(lines) x join public.stock_locations s on s.id = (x.value->>'location_id')::uuid
                        where s.premises_id is distinct from e.premises_id)) then
      raise exception 'A replayed sale below zero needs its recorded sale event (same key, time, actor and premises)' using errcode = 'HLV01';
    end if;
    if not exists (select 1 from public.users u where u.id = p_actor and u.organization_id = org) then
      raise exception 'The actor must be a user of this organization' using errcode = 'HLT01';
    end if;
  elsif not exists (select 1 from public.users u where u.id = p_actor and u.organization_id = org and u.status = 'Active') then
    raise exception 'The actor must be an active user of this organization' using errcode = 'HLT01';
  end if;

  -- Claim the key before writing anything. A concurrent claim of the same key waits here until the other commits
  -- or rolls back, then is answered as a repeat below.
  insert into public.stock_postings (organization_id, idempotency_key, document_type, document_id, reason, actor_user_id,
    occurred_at, allow_negative, request_hash)
  values (org, p_idempotency_key, p_document_type, p_document_id, p_reason, p_actor, occurred, allow_negative, hash)
  on conflict (organization_id, idempotency_key) do nothing
  returning id into claimed;
  if claimed is null then
    select * into existing from public.stock_postings s where s.organization_id = org and s.idempotency_key = p_idempotency_key;
    if existing.request_hash is distinct from hash then
      raise exception 'This idempotency key was already used for a different posting' using errcode = 'HLK01';
    end if;
    return query select existing.id, true;
    return;
  end if;

  -- Lock the balances in one order (no deadlock between postings), creating any that do not exist yet.
  for pair in select distinct (x.value->>'location_id')::uuid as loc, (x.value->>'batch_id')::uuid as bat
              from jsonb_array_elements(lines) x order by 1, 2 loop
    insert into public.stock_balances (organization_id, location_id, batch_id, on_hand)
    values (org, pair.loc, pair.bat, 0) on conflict (location_id, batch_id) do nothing;
    perform 1 from public.stock_balances b where b.location_id = pair.loc and b.batch_id = pair.bat for update;
  end loop;

  -- Opening stock (owner's review of PR #37): once per batch and location, unless that one was reversed, and
  -- never at a premises after its first sale. Checked after the locks, so a concurrent one waits and sees it.
  if p_document_type = 'opening_stock' then
    if exists (
      select 1 from jsonb_array_elements(lines) x
      join public.inventory_movements m on m.location_id = (x.value->>'location_id')::uuid and m.batch_id = (x.value->>'batch_id')::uuid
      join public.stock_postings p on p.id = m.posting_id
      where p.document_type = 'opening_stock' and p.id <> claimed
        and not exists (select 1 from public.stock_postings r where r.reverses_posting_id = p.id)) then
      raise exception 'Opening stock is posted once per batch and location (reverse it to post it again)' using errcode = 'HLO01';
    end if;
    if exists (
      select 1 from jsonb_array_elements(lines) x
      join public.stock_locations l on l.id = (x.value->>'location_id')::uuid
      join public.stock_locations s on s.premises_id = l.premises_id
      join public.inventory_movements m on m.location_id = s.id
      where l.premises_id is not null and m.movement_type = 'sale') then
      raise exception 'Opening stock is not posted at a premises after its first sale' using errcode = 'HLO01';
    end if;
  end if;

  insert into public.inventory_movements (organization_id, movement_type, location_id, batch_id, quantity, reason,
    source_document_type, source_document_id, actor_user_id, idempotency_key, occurred_at, posting_id, line_no)
  select org, x.value->>'movement_type', (x.value->>'location_id')::uuid, (x.value->>'batch_id')::uuid,
         (x.value->>'quantity')::integer, coalesce(p_reason, p_document_type), p_document_type, p_document_id, p_actor,
         p_idempotency_key, occurred, claimed, x.n
  from jsonb_array_elements(lines) with ordinality as x(value, n)
  order by x.n;

  if not allow_negative and exists (
    select 1 from public.stock_balances b
    join (select distinct (x.value->>'location_id')::uuid as loc, (x.value->>'batch_id')::uuid as bat
          from jsonb_array_elements(lines) x where (x.value->>'quantity')::bigint < 0) o
      on b.location_id = o.loc and b.batch_id = o.bat
    where b.on_hand < 0) then
    raise exception 'Not enough stock: the posting would take a balance below zero' using errcode = 'HLN01';
  end if;

  return query select claimed, false;
end $$;
