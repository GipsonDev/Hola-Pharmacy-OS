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
-- - The app changes a status only through change_batch_status(), which always names the actor (no stale actor),
--   checks the status the user saw, and answers a repeat with the original outcome.
-- - Opening stock (owner's review of PR #37): once per batch and location, unless that posting was reversed, and
--   never at a premises after its first sale, a recorded offline sale included (post_stock, error HLO01).
-- Reviews of PR A (decided 14 Dec 2026): stock leaves a quarantine location only by a release, by the pharmacist
-- in charge there, checked here too (post_stock, and reversing a quarantine posting); no adjustment in a quarantine
-- location; stock at a warehouse cannot be released or unblocked until warehouses have a responsible pharmacist;
-- postings lock the batches they touch, so an unblock never races them.
-- Errors: HLA01 professional authority missing; HLO01 opening stock not allowed; HLB01 the batch is not in the
-- status the user saw; check_violation for a move the table does not allow; HLT01 tenancy and actor.

alter table stock_batches
  add column created_at timestamptz not null default now(),
  add column created_by uuid references users(id),
  add column status_changed_by uuid references users(id),
  add column status_reason text,
  -- A recall or regulator notice number, when the change has one (AC-15).
  add column status_reference text check (status_reference is null or length(btrim(status_reference)) between 1 and 100),
  -- The request that made the latest change (change_batch_status), copied into the history (idempotency).
  add column status_idempotency_key text,
  add column status_request_hash text,
  add column status_changed_at timestamptz;

-- The app creates a batch (its identity only); it changes a status only through change_batch_status() below.
revoke insert, update on stock_batches from hola_app;
grant insert (organization_id, product_id, batch_number, expiry, manufacture_date, created_by) on stock_batches to hola_app;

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
  reference text,
  -- An unblock: the actor's credentials that made it lawful, at the premises holding the batch (compliance M4).
  credential_ids uuid[],
  -- The request that made the change: a repeat with the same key is answered, never applied twice (security re-check N1).
  idempotency_key text,
  request_hash text,
  changed_at timestamptz not null
);
create index on stock_batch_status_changes (organization_id, batch_id, changed_at);
create unique index stock_batch_status_changes_request on stock_batch_status_changes (organization_id, idempotency_key) where idempotency_key is not null;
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

-- Batches that exist already start their history as they are now, marked as such: their earlier history is unknown.
insert into stock_batch_status_changes (organization_id, batch_id, from_status, to_status, reason, changed_at)
select organization_id, id, null, status, 'Status when migration 0025 was applied; earlier history not recorded', created_at from stock_batches;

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
    if not exists (select 1 from public.master_products p where p.id = new.product_id and p.organization_id = new.organization_id) then
      raise exception 'Product belongs to another organization' using errcode = 'HLT01';
    end if;
    new.status_changed_by := null;
    new.status_reason := null;
    new.status_reference := null;
    new.status_idempotency_key := null;
    new.status_request_hash := null;
    new.status_changed_at := null;
    return new;
  end if;

  if new.status is not distinct from old.status then
    if new.status_changed_by is distinct from old.status_changed_by or new.status_reason is distinct from old.status_reason
       or new.status_reference is distinct from old.status_reference or new.status_idempotency_key is distinct from old.status_idempotency_key
       or new.status_request_hash is distinct from old.status_request_hash then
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
    -- The app changes a status only through change_batch_status(), which always names the actor.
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
    -- A warehouse has no pharmacist in charge yet: stock there keeps the batch blocked (decided 14 Dec 2026).
    if exists (
      select 1 from public.stock_balances b join public.stock_locations l on l.id = b.location_id
      where b.batch_id = new.id and b.on_hand > 0 and l.warehouse_id is not null) then
      raise exception 'A batch with stock at a warehouse cannot be unblocked until warehouses have a responsible pharmacist'
        using errcode = 'HLA01';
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
    insert into public.stock_batch_status_changes (organization_id, batch_id, from_status, to_status, changed_by, reason, reference,
      idempotency_key, request_hash, credential_ids, changed_at)
    values (new.organization_id, new.id, old.status, new.status, new.status_changed_by, new.status_reason, new.status_reference,
      new.status_idempotency_key, new.status_request_hash,
      -- An unblock records the actor's valid Pharmacist credentials at the premises holding the batch (or at all
      -- their premises when none holds it): the professional authority behind it, as it was then.
      case when new.status = 'Available' then array(
        select pc.id from public.professional_credentials pc
        where pc.user_id = new.status_changed_by and pc.organization_id = new.organization_id and pc.designation = 'Pharmacist'
          and pc.status = 'Verified' and pc.expiry > public.app_business_day()
          and (pc.premises_id in (select l.premises_id from public.stock_balances b join public.stock_locations l on l.id = b.location_id
                                  where b.batch_id = new.id and b.on_hand > 0 and l.premises_id is not null)
               or not exists (select 1 from public.stock_balances b where b.batch_id = new.id and b.on_hand > 0))
        order by pc.id) end,
      coalesce(new.status_changed_at, clock_timestamp()));
  end if;
  return null;
end $$;
create trigger stock_batches_history after insert or update on stock_batches
  for each row execute function stock_batch_status_history();

-- The only way the app changes a batch's status: names the actor (never a stale one), the status the user saw
-- (p_from), a reason and, for a recall or notice, its reference. Each request carries an idempotency key: a repeat
-- with the same key and content returns the original change, even if the batch changed again since; the same key
-- with other content is refused (non-negotiable 9; security re-check N1). Returns the status it changed from, read
-- under the lock (re-check N3). Who may block is decided by the API (canChangeBatchStatus); the moves and
-- unblocking are checked by stock_batch_checks.
create function change_batch_status(p_idempotency_key text, p_batch uuid, p_from text, p_to text, p_actor uuid, p_reason text, p_reference text)
returns table (replayed boolean, from_status text, previous_reason text, previous_reference text)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
#variable_conflict use_column
declare
  org uuid := public.app_current_org();
  current public.stock_batches;
  done public.stock_batch_status_changes;
  hash text;
begin
  if org is null then
    raise exception 'No organization in this session' using errcode = 'HLT01';
  end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 200 then
    raise exception 'A status change needs an idempotency key of 1 to 200 characters' using errcode = 'HLV01';
  end if;
  hash := encode(sha256(convert_to(jsonb_build_object(
    'batch', p_batch, 'from', p_from, 'to', p_to, 'actor', p_actor, 'reason', p_reason, 'reference', p_reference)::text, 'UTF8')), 'hex');
  -- The lock first (FOR NO KEY UPDATE: postings referencing the batch are not blocked by it), then the key, so two
  -- requests with one key are answered one after the other.
  select * into current from public.stock_batches b where b.id = p_batch and b.organization_id = org for no key update;
  if current.id is null then
    raise exception 'No such batch in this organization' using errcode = 'HLT01';
  end if;
  select * into done from public.stock_batch_status_changes h where h.organization_id = org and h.idempotency_key = p_idempotency_key;
  if done.id is not null then
    if done.request_hash is distinct from hash then
      raise exception 'This idempotency key was already used for a different change' using errcode = 'HLK01';
    end if;
    return query select true, done.from_status, null::text, null::text;
    return;
  end if;
  if current.status is distinct from p_from then
    raise exception 'The batch is % now, not %', current.status, p_from using errcode = 'HLB01';
  end if;
  update public.stock_batches set status = p_to, status_changed_by = p_actor, status_reason = p_reason, status_reference = p_reference,
    status_idempotency_key = p_idempotency_key, status_request_hash = hash
  where id = p_batch;
  return query select false, current.status, current.status_reason, current.status_reference;
end $$;
revoke all on function change_batch_status(text, uuid, text, text, uuid, text, text) from public;
grant execute on function change_batch_status(text, uuid, text, text, uuid, text, text) to hola_app;

-- The first-sale checks for opening stock look up sales by location and recorded sale events by premises.
create index inventory_movements_sales_by_location on inventory_movements (location_id, movement_type);
create index offline_sync_events_by_premises on offline_sync_events (organization_id, premises_id, event_type);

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
    -- Stock leaves a quarantine location only by a release (the pharmacist in charge), never by adjustment
    -- (reviews of Step 2.5 PR A, decided 14 Dec 2026).
    if p_document_type = 'adjustment' and exists (select 1 from public.stock_locations s where s.id = loc and s.kind = 'Quarantine') then
      raise exception 'No adjustment in a quarantine location: stock leaves quarantine only by a release' using errcode = 'HLV01';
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
  -- ... and in its direction: a quarantine takes stock from a sellable location into a quarantine location; a
  -- release takes it out of a quarantine location into a sellable one (compliance and security re-checks, N1/N2).
  if p_document_type in ('quarantine', 'release') and exists (
    select 1 from jsonb_array_elements(lines) x join public.stock_locations s on s.id = (x.value->>'location_id')::uuid
    where ((x.value->>'quantity')::bigint < 0) = (p_document_type = 'quarantine')
            and (s.kind = 'Quarantine' or not s.sellable)
       or ((x.value->>'quantity')::bigint > 0) = (p_document_type = 'quarantine')
            and s.kind <> 'Quarantine') then
    raise exception 'A quarantine moves stock from sellable stock into a quarantine location; a release, the other way'
      using errcode = 'HLV01';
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

  -- A release (out of quarantine into sellable stock) is a professional decision: the pharmacist in charge at
  -- that premises (role and own valid Pharmacist credential there), checked here as well as in the API
  -- (non-negotiable 6). A warehouse has no pharmacist in charge yet: nothing is released there.
  if p_document_type = 'release' then
    if exists (select 1 from jsonb_array_elements(lines) x join public.stock_locations s on s.id = (x.value->>'location_id')::uuid
               where s.premises_id is null) then
      raise exception 'Stock is not released at a warehouse until warehouses have a responsible pharmacist' using errcode = 'HLA01';
    end if;
    if exists (select 1 from (select distinct s.premises_id from jsonb_array_elements(lines) x
                              join public.stock_locations s on s.id = (x.value->>'location_id')::uuid) h
               where not public.range_authorizer_qualifies(p_actor, org, h.premises_id, public.app_business_day())) then
      raise exception 'Only the pharmacist in charge, with a valid Pharmacist credential there, releases stock from quarantine'
        using errcode = 'HLA01';
    end if;
  end if;

  -- An opening stock at a premises that has already sold is refused before it takes the premises' lock, so it
  -- never makes that premises' sales wait (security re-check N4); the same check runs again under the lock below.
  if p_document_type = 'opening_stock' and (exists (
      select 1 from jsonb_array_elements(lines) x
      join public.stock_locations l on l.id = (x.value->>'location_id')::uuid
      join public.stock_locations s on s.premises_id = l.premises_id
      join public.inventory_movements m on m.location_id = s.id
      where l.premises_id is not null and m.movement_type = 'sale')
    or exists (
      select 1 from jsonb_array_elements(lines) x
      join public.stock_locations l on l.id = (x.value->>'location_id')::uuid
      join public.offline_sync_events e on e.organization_id = org and e.premises_id = l.premises_id
      where e.event_type = 'sale.committed' and e.status <> 'rejected')) then
    raise exception 'Opening stock is not posted at a premises after its first sale' using errcode = 'HLO01';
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

  -- A premises' first sale and its opening stock never pass each other: opening stock takes the premises' lock
  -- alone, sales share it (security review of PR A, M3). Locks in one order: premises, batches, balances.
  if p_document_type in ('opening_stock', 'sale') then
    for pair in select distinct s.premises_id as prem from jsonb_array_elements(lines) x
                join public.stock_locations s on s.id = (x.value->>'location_id')::uuid where s.premises_id is not null order by 1 loop
      if p_document_type = 'opening_stock' then
        perform pg_advisory_xact_lock(hashtextextended('first_sale:' || pair.prem::text, 0));
      else
        perform pg_advisory_xact_lock_shared(hashtextextended('first_sale:' || pair.prem::text, 0));
      end if;
    end loop;
  end if;

  -- The batches it touches, so a batch's status cannot change underneath (an unblock checks who holds it).
  perform 1 from public.stock_batches b
  where b.id in (select distinct (x.value->>'batch_id')::uuid from jsonb_array_elements(lines) x) order by b.id for share;
  -- ... and, once they are locked: a release puts stock back into sellable stock, so never for a blocked or
  -- expired batch (AC-07; the API checks it first, this holds even if a recall came in between).
  if p_document_type = 'release' and exists (
    select 1 from jsonb_array_elements(lines) x join public.stock_batches b on b.id = (x.value->>'batch_id')::uuid
    where b.status <> 'Available' or b.expiry <= public.app_business_day()) then
    raise exception 'A blocked or expired batch is not released into sellable stock' using errcode = 'HLV01';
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
      where l.premises_id is not null and m.movement_type = 'sale')
    or exists (
      -- A sale made offline and recorded, but not yet posted, is a first sale too.
      select 1 from jsonb_array_elements(lines) x
      join public.stock_locations l on l.id = (x.value->>'location_id')::uuid
      join public.offline_sync_events e on e.organization_id = org and e.premises_id = l.premises_id
      where e.event_type = 'sale.committed' and e.status <> 'rejected') then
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

-- reverse_stock_posting (migration 0023), with reversing a quarantine posting treated as a release, and the
-- batches locked as post_stock locks them.
create or replace function reverse_stock_posting(
  p_idempotency_key text,
  p_posting_id uuid,
  p_actor uuid,
  p_reason text
) returns table (posting_id uuid, replayed boolean)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
#variable_conflict use_column
declare
  org uuid := public.app_current_org();
  original public.stock_postings;
  existing public.stock_postings;
  hash text;
  claimed uuid;
  occurred timestamptz := clock_timestamp();
  pair record;
begin
  if org is null then
    raise exception 'No organization in this session' using errcode = 'HLT01';
  end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 200 then
    raise exception 'A posting needs an idempotency key of 1 to 200 characters' using errcode = 'HLV01';
  end if;
  if p_reason is null or length(btrim(p_reason)) not between 3 and 200 or length(p_reason) > 200 then
    raise exception 'A reversal needs a reason of 3 to 200 characters' using errcode = 'HLV01';
  end if;
  hash := encode(sha256(convert_to(jsonb_build_object(
    'reverses', p_posting_id, 'actor', p_actor, 'reason', p_reason)::text, 'UTF8')), 'hex');

  -- A repeat of a posted request is answered first, whatever has changed since (AC-18).
  select * into existing from public.stock_postings s where s.organization_id = org and s.idempotency_key = p_idempotency_key;
  if existing.id is not null then
    if existing.request_hash is distinct from hash then
      raise exception 'This idempotency key was already used for a different posting' using errcode = 'HLK01';
    end if;
    return query select existing.id, true;
    return;
  end if;

  if not exists (select 1 from public.users u where u.id = p_actor and u.organization_id = org and u.status = 'Active') then
    raise exception 'The actor must be an active user of this organization' using errcode = 'HLT01';
  end if;
  select * into original from public.stock_postings s where s.id = p_posting_id and s.organization_id = org;
  if original.id is null then
    raise exception 'No such posting in this organization' using errcode = 'HLR01';
  end if;
  if original.document_type = 'reversal' then
    raise exception 'A reversal is never reversed: post the correct movement instead' using errcode = 'HLR01';
  end if;
  -- Reversing a quarantine posting puts the stock back into sellable stock: that is a release, so it needs the
  -- pharmacist in charge there, and never at a warehouse (reviews of Step 2.5 PR A, H1).
  if original.document_type = 'quarantine' then
    if exists (select 1 from public.inventory_movements m join public.stock_locations s on s.id = m.location_id
               where m.posting_id = p_posting_id and s.premises_id is null) then
      raise exception 'Stock is not released at a warehouse until warehouses have a responsible pharmacist' using errcode = 'HLA01';
    end if;
    if exists (select 1 from (select distinct s.premises_id from public.inventory_movements m join public.stock_locations s on s.id = m.location_id
                              where m.posting_id = p_posting_id) h
               where not public.range_authorizer_qualifies(p_actor, org, h.premises_id, public.app_business_day())) then
      raise exception 'Only the pharmacist in charge, with a valid Pharmacist credential there, releases stock from quarantine'
        using errcode = 'HLA01';
    end if;
  end if;

  begin
    insert into public.stock_postings (organization_id, idempotency_key, document_type, document_id, reason, actor_user_id,
      occurred_at, reverses_posting_id, request_hash)
    values (org, p_idempotency_key, 'reversal', p_posting_id::text, p_reason, p_actor, occurred, p_posting_id, hash)
    on conflict (organization_id, idempotency_key) do nothing
    returning id into claimed;
  exception when unique_violation then
    raise exception 'This posting has already been reversed' using errcode = 'HLR01';
  end;
  if claimed is null then
    select * into existing from public.stock_postings s where s.organization_id = org and s.idempotency_key = p_idempotency_key;
    if existing.request_hash is distinct from hash then
      raise exception 'This idempotency key was already used for a different posting' using errcode = 'HLK01';
    end if;
    return query select existing.id, true;
    return;
  end if;

  -- The batches it touches, so a batch's status cannot change underneath (as post_stock does).
  perform 1 from public.stock_batches b
  where b.id in (select m.batch_id from public.inventory_movements m where m.posting_id = p_posting_id) order by b.id for share;
  -- ... and, once they are locked: stock of a blocked or expired batch never goes back into sellable stock.
  if original.document_type = 'quarantine' and exists (
    select 1 from public.inventory_movements m join public.stock_batches b on b.id = m.batch_id
    where m.posting_id = p_posting_id and (b.status <> 'Available' or b.expiry <= public.app_business_day())) then
    raise exception 'A blocked or expired batch is not put back into sellable stock' using errcode = 'HLV01';
  end if;

  for pair in select distinct m.location_id as loc, m.batch_id as bat from public.inventory_movements m
              where m.posting_id = p_posting_id order by 1, 2 loop
    perform 1 from public.stock_balances b where b.location_id = pair.loc and b.batch_id = pair.bat for update;
  end loop;

  insert into public.inventory_movements (organization_id, movement_type, location_id, batch_id, quantity, reason,
    source_document_type, source_document_id, actor_user_id, idempotency_key, occurred_at, posting_id, line_no, reverses_movement_id)
  select org, 'reversal', m.location_id, m.batch_id, -m.quantity, p_reason, 'reversal', p_posting_id::text, p_actor,
         p_idempotency_key, occurred, claimed, m.line_no, m.id
  from public.inventory_movements m where m.posting_id = p_posting_id order by m.line_no;

  -- Online, a reversal never takes a balance below zero: correct that with an adjustment instead.
  if exists (
    select 1 from public.stock_balances b
    join (select distinct m.location_id as loc, m.batch_id as bat from public.inventory_movements m
          where m.posting_id = p_posting_id and m.quantity > 0) o
      on b.location_id = o.loc and b.batch_id = o.bat
    where b.on_hand < 0) then
    raise exception 'Not enough stock: the reversal would take a balance below zero' using errcode = 'HLN01';
  end if;

  return query select claimed, false;
end $$;
