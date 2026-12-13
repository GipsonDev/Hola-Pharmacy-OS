-- Phase 2 Step 2.4 PR A: the posting service (spec §7.1, §7.4; AC-14, AC-18). post_stock and reverse_stock_posting
-- are the only way to write inventory_movements: the app role loses its insert grant and may only call them.
--
-- - One posting per business document (stock_postings): claimed by its idempotency key before anything is
--   written; the same key again returns the original posting, and with different content it is refused.
-- - The organization comes from the session (app_current_org()), never from a parameter.
-- - A posting is corrected only by reversing it whole, once, with a reason.
-- - Online, no balance goes below zero. Only a replayed offline sale may (it happened at the counter), and only
--   for a sale event the server has recorded (offline_sync_events, same key, time and actor); the shortfall shows
--   in negative_stock_exceptions.
-- - Online postings happen at the server's time; only a replayed sale names the counter's time.
-- - A repeat of a posted request is answered before the actor is checked again, so a retry (or a synced sale by
--   someone suspended since) gets the original posting (AC-18).
-- - Quarantine and release move stock within one premises or warehouse; between sites is a transfer.
-- Errors the API maps: HLV01 invalid posting, HLK01 key reused with other content, HLN01 not enough stock,
-- HLR01 reversal not allowed, HLT01 tenancy or actor refused (a missing grant stays 42501, a server error).

-- Batches: cost comes with goods receipts in Phase 3 (the receipt line's total, whole TZS), not with the batch.
alter table stock_batches alter column unit_cost_tzs drop not null;
-- A batch's identity (product, number, expiry) never changes once stock may refer to it; only its status does
-- (quarantine, recall: Step 2.5). Batches are never deleted.
revoke update, delete on stock_batches from hola_app;
grant update (status) on stock_batches to hola_app;

create table stock_postings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  idempotency_key text not null check (length(idempotency_key) between 1 and 200),
  document_type text not null check (document_type in
    ('opening_stock', 'purchase_receipt', 'adjustment', 'quarantine', 'release', 'sale', 'reversal')),
  document_id text not null check (length(document_id) between 1 and 200),
  reason text check (reason is null or length(reason) between 3 and 200),
  actor_user_id uuid not null references users(id),
  -- When it happened: the server's time, or the counter's for a replayed sale.
  occurred_at timestamptz not null,
  posted_at timestamptz not null default clock_timestamp(),
  allow_negative boolean not null default false,
  reverses_posting_id uuid references stock_postings(id),
  -- sha-256 of the request as post_stock received it: a replay must match it.
  request_hash text not null,
  unique (organization_id, idempotency_key),
  unique (reverses_posting_id),
  check ((document_type = 'reversal') = (reverses_posting_id is not null))
);
create index on stock_postings (organization_id, document_type, document_id);

alter table stock_postings enable row level security;
alter table stock_postings force row level security;
create policy tenant_isolation on stock_postings
  using (organization_id = app_current_org()) with check (organization_id = app_current_org());
create trigger stock_postings_append_only before update or delete on stock_postings
  for each row execute function forbid_mutation();
create trigger stock_postings_no_truncate before truncate on stock_postings
  for each statement execute function forbid_mutation();
revoke all on stock_postings from hola_app;
grant select on stock_postings to hola_app;

-- Every movement belongs to a posting, numbered. The old key (organization, idempotency key, batch, location)
-- refused a valid posting with two lines on one batch and location (one box and three tablets, AC-09).
alter table inventory_movements
  add column posting_id uuid references stock_postings(id),
  add column line_no integer check (line_no between 1 and 500),
  drop constraint inventory_movements_organization_id_idempotency_key_batch_i_key,
  add constraint inventory_movements_posting_line unique (posting_id, line_no),
  -- NOT VALID: binds every new movement; rows from before this migration (none in production) are left as they are.
  add constraint inventory_movements_posted check (posting_id is not null and line_no is not null) not valid,
  add constraint inventory_movements_reversal_linked check ((movement_type = 'reversal') = (reverses_movement_id is not null)) not valid;
create unique index inventory_movements_reversed_once on inventory_movements (reverses_movement_id) where reverses_movement_id is not null;
revoke insert on inventory_movements from hola_app;
alter table inventory_movements alter column posted_at set default clock_timestamp();

-- Posts a business document as one posting. p_lines: a JSON array of
-- {"movement_type", "location_id", "batch_id", "quantity"} in signed whole base units.
create function post_stock(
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

-- Reverses a whole posting, once, with a reason: every line, linked to the line it reverses (AC-14).
create function reverse_stock_posting(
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

revoke all on function post_stock(text, text, text, uuid, text, timestamptz, boolean, jsonb) from public;
revoke all on function reverse_stock_posting(text, uuid, uuid, text) from public;
grant execute on function post_stock(text, text, text, uuid, text, timestamptz, boolean, jsonb) to hola_app;
grant execute on function reverse_stock_posting(text, uuid, uuid, text) to hola_app;
