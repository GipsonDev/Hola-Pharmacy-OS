-- Phase 2 Step 2.5 PR B: stock counts with approval (spec §7.4; AC-14), decided 14 Dec 2026.
--
-- - A count sheet covers one location of a premises; only one is open (Open or Submitted) per location at a time.
--   Opening it lists every batch with stock there, with the balance then (expected_qty, never shown to the
--   counter: the API keeps the count blind).
-- - Each line keeps the counted quantity, who counted it and when, the ledger balance at that moment
--   (balance_at_count) and whether that batch and location had a movement since the sheet was opened
--   (moved_since_open), so the approver can ask for a recount. A batch found that the sheet did not list is added.
-- - The variance of a line is counted - balance_at_count, so sales during the count do not distort it.
-- - Submitted when every line is counted; no line changes after that.
-- - A second person with an approver role at that premises (General Manager, Superintendent / PIC, or the Owner)
--   approves or rejects it, never anyone who opened, submitted or counted it, the Owner included. Approval posts
--   the variances through post_stock (document stock_count, movements count_variance), which accepts them only for
--   that submitted count, exactly as its lines give them. A rejected or cancelled count posts nothing.
-- - Counts never edit history: a decided count never changes; nothing is deleted.
-- The app reads the tables and changes them only through the functions below.
--
-- Reviews of PR B (decided 14 Dec 2026):
-- - Every figure entered is kept (stock_count_entries, append-only): a recount never erases who counted first, and
--   nobody who ever entered a figure decides the count.
-- - A count's variances are posted only by approve_stock_count (post_stock refuses 'stock_count'; the posting is
--   made by post_stock_core, which the app cannot call), once per count, and never reversed (a wrong count is
--   corrected by a new count).
-- - Approving a count with a variance needs a reason; with a variance at a quarantine location or on a batch that
--   is not Available, it needs the pharmacist in charge (role and own valid Pharmacist credential there).
-- - Approval is refused (recount) when a movement that happened before a line was counted reached the server only
--   after it (an offline sale synced late): the count already saw it.
-- - Counting is checked here too: a counter role at that premises, or the Owner. A sheet has at most 500 lines.
-- Errors: HLC01 the count is not in the state the action needs (or one is already open there); HLC02 recount
-- needed; HLP01 not permitted (role, or took part in the count); HLA01 the pharmacist in charge is needed; HLV01
-- invalid; HLK01 key reused; HLN01 not enough stock; HLT01 tenancy and actor.

create table stock_counts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  premises_id uuid not null references premises(id),
  location_id uuid not null references stock_locations(id),
  status text not null check (status in ('Open', 'Submitted', 'Approved', 'Rejected', 'Cancelled')),
  open_key text not null check (length(open_key) between 1 and 200),
  opened_by uuid not null references users(id),
  opened_at timestamptz not null default clock_timestamp(),
  submitted_by uuid references users(id),
  submitted_at timestamptz,
  decided_by uuid references users(id),
  decided_at timestamptz,
  decision_reason text check (decision_reason is null or length(btrim(decision_reason)) between 3 and 200),
  posting_id uuid references stock_postings(id),
  unique (organization_id, open_key),
  check ((status in ('Submitted', 'Approved', 'Rejected')) = (submitted_by is not null)),
  check ((status in ('Approved', 'Rejected', 'Cancelled')) = (decided_by is not null))
);
create unique index stock_counts_one_open_per_location on stock_counts (location_id) where status in ('Open', 'Submitted');
create index on stock_counts (organization_id, premises_id, opened_at desc);

create table stock_count_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  count_id uuid not null references stock_counts(id),
  batch_id uuid not null references stock_batches(id),
  -- The balance when the sheet was opened; null for a batch found during the count.
  expected_qty integer,
  counted_qty integer check (counted_qty is null or counted_qty >= 0),
  counted_by uuid references users(id),
  counted_at timestamptz,
  balance_at_count integer,
  moved_since_open boolean,
  unique (count_id, batch_id),
  check ((counted_qty is null) = (counted_by is null) and (counted_qty is null) = (counted_at is null)
         and (counted_qty is null) = (balance_at_count is null) and (counted_qty is null) = (moved_since_open is null))
);

-- Every figure entered on a sheet, kept for good: who counted what, when, against which balance.
create table stock_count_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  count_id uuid not null references stock_counts(id),
  batch_id uuid not null references stock_batches(id),
  counted_qty integer not null check (counted_qty >= 0),
  counted_by uuid not null references users(id),
  counted_at timestamptz not null,
  balance_at_count integer not null
);
create index on stock_count_entries (count_id, counted_by);
create trigger stock_count_entries_append_only before update on stock_count_entries for each row execute function forbid_mutation();

do $$
declare t text;
begin
  foreach t in array array['stock_counts', 'stock_count_lines', 'stock_count_entries'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (organization_id = app_current_org()) with check (organization_id = app_current_org())', t);
    execute format('create trigger %I before delete on %I for each row execute function forbid_mutation()', t || '_no_delete', t);
    execute format('create trigger %I before truncate on %I for each statement execute function forbid_mutation()', t || '_no_truncate', t);
    execute format('revoke all on %I from hola_app', t);
    execute format('grant select on %I to hola_app', t);
  end loop;
end $$;

-- A decided count never changes; a line changes only while its count is open.
create function stock_count_frozen() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if tg_table_name = 'stock_counts' then
    if old.status in ('Approved', 'Rejected', 'Cancelled') then
      raise exception 'A decided count never changes' using errcode = 'HLC01';
    end if;
  elsif (select c.status from public.stock_counts c where c.id = old.count_id) <> 'Open' then
    raise exception 'A count line changes only while its count is open' using errcode = 'HLC01';
  end if;
  return new;
end $$;
create trigger stock_counts_frozen before update on stock_counts for each row execute function stock_count_frozen();
create trigger stock_count_lines_frozen before update on stock_count_lines for each row execute function stock_count_frozen();

-- Whether `actor` may approve, reject or cancel at `premises`: active, and a General Manager or Superintendent / PIC
-- there, or the Owner (role in force today).
create function stock_count_approver(actor uuid, org uuid, premises uuid) returns boolean
language sql
stable
set search_path = pg_catalog, public
as $$
  select exists (select 1 from public.users u where u.id = actor and u.organization_id = org and u.status = 'Active')
     and exists (select 1 from public.role_assignments ra
                 where ra.user_id = actor and ra.organization_id = org
                   and ((ra.role = 'Owner' and ra.premises_id is null) or (ra.role in ('General Manager', 'Superintendent / PIC') and ra.premises_id = premises))
                   and ra.effective_from <= public.app_business_day()
                   and (ra.effective_to is null or ra.effective_to >= public.app_business_day()))
$$;

-- Whether `actor` may count at `premises`: an Inventory Officer, PharmTech, General Manager or Superintendent / PIC
-- there, or the Owner (role in force today). Checked here as well as in the API (compliance review L1).
create function stock_count_counter(actor uuid, org uuid, premises uuid) returns boolean
language sql
stable
set search_path = pg_catalog, public
as $$
  select exists (select 1 from public.role_assignments ra
                 where ra.user_id = actor and ra.organization_id = org
                   and ((ra.role = 'Owner' and ra.premises_id is null)
                        or (ra.role in ('Inventory Officer', 'PharmTech', 'General Manager', 'Superintendent / PIC') and ra.premises_id = premises))
                   and ra.effective_from <= public.app_business_day()
                   and (ra.effective_to is null or ra.effective_to >= public.app_business_day()))
$$;

create function stock_count_actor(actor uuid, org uuid) returns void
language plpgsql
stable
set search_path = pg_catalog, public
as $$
begin
  if org is null then
    raise exception 'No organization in this session' using errcode = 'HLT01';
  end if;
  if not exists (select 1 from public.users u where u.id = actor and u.organization_id = org and u.status = 'Active') then
    raise exception 'The actor must be an active user of this organization' using errcode = 'HLT01';
  end if;
end $$;

-- Opens a count sheet at a location (one open per location), listing every batch with stock there.
create function open_stock_count(p_key text, p_location uuid, p_actor uuid)
returns table (count_id uuid, replayed boolean)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
#variable_conflict use_column
declare
  org uuid := public.app_current_org();
  prem uuid;
  existing public.stock_counts;
  created uuid;
begin
  perform public.stock_count_actor(p_actor, org);
  if p_key is null or length(p_key) not between 1 and 200 then
    raise exception 'Opening a count needs an idempotency key of 1 to 200 characters' using errcode = 'HLV01';
  end if;
  select * into existing from public.stock_counts c where c.organization_id = org and c.open_key = p_key;
  if existing.id is not null then
    if existing.location_id is distinct from p_location or existing.opened_by is distinct from p_actor then
      raise exception 'This idempotency key was already used for another count' using errcode = 'HLK01';
    end if;
    return query select existing.id, true;
    return;
  end if;
  select s.premises_id into prem from public.stock_locations s where s.id = p_location and s.organization_id = org;
  if prem is null then
    raise exception 'Counts are taken at a location of a premises of this organization' using errcode = 'HLV01';
  end if;
  if not public.stock_count_counter(p_actor, org, prem) then
    raise exception 'Only a counter at this premises, or the Owner, opens a count' using errcode = 'HLP01';
  end if;
  if (select count(*) from public.stock_balances b where b.location_id = p_location and b.on_hand <> 0) > 500 then
    raise exception 'A sheet has at most 500 lines: count this location in parts (split it into smaller locations)' using errcode = 'HLV01';
  end if;
  begin
    insert into public.stock_counts (organization_id, premises_id, location_id, status, open_key, opened_by)
    values (org, prem, p_location, 'Open', p_key, p_actor) returning id into created;
  exception when unique_violation then
    -- The same request at the same moment is answered as a repeat; anything else: a count is already open here.
    select * into existing from public.stock_counts c where c.organization_id = org and c.open_key = p_key;
    if existing.id is not null and existing.location_id = p_location and existing.opened_by = p_actor then
      return query select existing.id, true;
      return;
    end if;
    raise exception 'A count is already open at this location' using errcode = 'HLC01';
  end;
  insert into public.stock_count_lines (organization_id, count_id, batch_id, expected_qty)
  select org, created, b.batch_id, b.on_hand from public.stock_balances b where b.location_id = p_location and b.on_hand <> 0;
  return query select created, false;
end $$;

-- Records (or records again) the counted quantity of a batch on an open sheet, with the balance at that moment
-- and whether the stock moved since the sheet was opened. A batch the sheet did not list is added.
create function record_count_line(p_count uuid, p_batch uuid, p_counted numeric, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  org uuid := public.app_current_org();
  c public.stock_counts;
  balance integer;
  moved boolean;
begin
  perform public.stock_count_actor(p_actor, org);
  select * into c from public.stock_counts s where s.id = p_count and s.organization_id = org for update;
  if c.id is null then
    raise exception 'No such count in this organization' using errcode = 'HLT01';
  end if;
  if c.status <> 'Open' then
    raise exception 'The count is %, not open', c.status using errcode = 'HLC01';
  end if;
  if not public.stock_count_counter(p_actor, org, c.premises_id) then
    raise exception 'Only a counter at this premises, or the Owner, counts' using errcode = 'HLP01';
  end if;
  if not exists (select 1 from public.stock_batches b where b.id = p_batch and b.organization_id = org) then
    raise exception 'Batch of another organization' using errcode = 'HLV01';
  end if;
  if p_counted is null or p_counted <> trunc(p_counted) or p_counted < 0 or p_counted > 2147483647 then
    raise exception 'A counted quantity is a whole number of base units, zero or more' using errcode = 'HLV01';
  end if;
  if not exists (select 1 from public.stock_count_lines l where l.count_id = c.id and l.batch_id = p_batch)
     and (select count(*) from public.stock_count_lines l where l.count_id = c.id) >= 500 then
    raise exception 'A sheet has at most 500 lines' using errcode = 'HLV01';
  end if;
  -- Read the balance under a share lock: a posting in flight on it (stamped before this line, committed after)
  -- commits first and is in the balance, so every movement not in it is posted after counted_at and the
  -- late-sync check on approval sees it (security re-review M-B). The zero row makes a first posting wait too.
  insert into public.stock_balances (organization_id, location_id, batch_id, on_hand)
  values (org, c.location_id, p_batch, 0) on conflict (location_id, batch_id) do nothing;
  select b.on_hand into balance from public.stock_balances b where b.location_id = c.location_id and b.batch_id = p_batch for share;
  balance := coalesce(balance, 0);
  -- Moved: a movement posted since the sheet was opened, or a balance that is no longer what the sheet listed (a
  -- posting stamped before the sheet opened but committed after; security review M2).
  select exists (select 1 from public.inventory_movements m
                 where m.location_id = c.location_id and m.batch_id = p_batch and m.posted_at > c.opened_at)
      or balance is distinct from coalesce((select l.expected_qty from public.stock_count_lines l where l.count_id = c.id and l.batch_id = p_batch), 0)
    into moved;
  insert into public.stock_count_lines (organization_id, count_id, batch_id, expected_qty, counted_qty, counted_by, counted_at, balance_at_count, moved_since_open)
  values (org, c.id, p_batch, null, p_counted::integer, p_actor, clock_timestamp(), balance, moved)
  on conflict (count_id, batch_id) do update set counted_qty = excluded.counted_qty, counted_by = excluded.counted_by,
    counted_at = excluded.counted_at, balance_at_count = excluded.balance_at_count, moved_since_open = excluded.moved_since_open;
  -- Every figure is kept: a recount never erases who counted first (reviews M1/M3).
  insert into public.stock_count_entries (organization_id, count_id, batch_id, counted_qty, counted_by, counted_at, balance_at_count)
  values (org, c.id, p_batch, p_counted::integer, p_actor, clock_timestamp(), balance);
end $$;

-- Submits an open sheet once every line is counted. A repeat by the same person is answered.
create function submit_stock_count(p_count uuid, p_actor uuid)
returns table (replayed boolean)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  org uuid := public.app_current_org();
  c public.stock_counts;
begin
  perform public.stock_count_actor(p_actor, org);
  select * into c from public.stock_counts s where s.id = p_count and s.organization_id = org for update;
  if c.id is null then
    raise exception 'No such count in this organization' using errcode = 'HLT01';
  end if;
  -- A repeat by whoever submitted it is answered, also once the count has been decided (security review L3).
  if c.status in ('Submitted', 'Approved', 'Rejected') and c.submitted_by = p_actor then
    return query select true;
    return;
  end if;
  if c.status <> 'Open' then
    raise exception 'The count is %, not open', c.status using errcode = 'HLC01';
  end if;
  if not public.stock_count_counter(p_actor, org, c.premises_id) then
    raise exception 'Only a counter at this premises, or the Owner, submits a count' using errcode = 'HLP01';
  end if;
  if exists (select 1 from public.stock_count_lines l where l.count_id = c.id and l.counted_qty is null) then
    raise exception 'Every line is counted before the sheet is submitted' using errcode = 'HLV01';
  end if;
  update public.stock_counts set status = 'Submitted', submitted_by = p_actor, submitted_at = clock_timestamp() where id = c.id;
  return query select false;
end $$;

-- Whether the actor may decide the count: an approver at its premises who took no part in it.
create function stock_count_decider(c public.stock_counts, actor uuid) returns void
language plpgsql
stable
set search_path = pg_catalog, public
as $$
begin
  -- Everyone who ever entered a figure took part, even if someone recounted their line since (reviews M1/M3).
  if actor = c.opened_by or actor = c.submitted_by
     or exists (select 1 from public.stock_count_entries e where e.count_id = c.id and e.counted_by = actor) then
    raise exception 'Nobody decides a count they opened, submitted or counted' using errcode = 'HLP01';
  end if;
  if not public.stock_count_approver(actor, c.organization_id, c.premises_id) then
    raise exception 'Only a General Manager or Superintendent / PIC at this premises, or the Owner, decides a count' using errcode = 'HLP01';
  end if;
end $$;

-- Approves a submitted count and posts its variances (none when every line matches). A repeat by the same
-- approver is answered.
create function approve_stock_count(p_count uuid, p_actor uuid, p_reason text)
returns table (posting_id uuid, replayed boolean)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
#variable_conflict use_column
declare
  org uuid := public.app_current_org();
  c public.stock_counts;
  variances jsonb;
  posted uuid;
  bat uuid;
begin
  perform public.stock_count_actor(p_actor, org);
  select * into c from public.stock_counts s where s.id = p_count and s.organization_id = org for update;
  if c.id is null then
    raise exception 'No such count in this organization' using errcode = 'HLT01';
  end if;
  if c.status = 'Approved' and c.decided_by = p_actor then
    return query select c.posting_id, true;
    return;
  end if;
  if c.status <> 'Submitted' then
    raise exception 'The count is %, not submitted', c.status using errcode = 'HLC01';
  end if;
  perform public.stock_count_decider(c, p_actor);
  -- Lock the count's batches, then its balances, in post_stock_core's order, before checking anything: a sync
  -- still in flight on one of them commits first and is seen below, and a recall cannot land between the
  -- pharmacist gate and the posting (security re-review M-A, L-B). post_stock_core's own locks are then no-ops.
  perform 1 from public.stock_batches b
  where b.id in (select l.batch_id from public.stock_count_lines l where l.count_id = c.id) order by b.id for share;
  -- One balance at a time, in order, creating it if missing, exactly as post_stock_core does (re-check, info 3).
  for bat in select l.batch_id from public.stock_count_lines l where l.count_id = c.id order by l.batch_id loop
    insert into public.stock_balances (organization_id, location_id, batch_id, on_hand)
    values (org, c.location_id, bat, 0) on conflict (location_id, batch_id) do nothing;
    perform 1 from public.stock_balances b where b.location_id = c.location_id and b.batch_id = bat for update;
  end loop;
  -- A movement that happened before a line was counted but reached the server only after it (an offline sale synced
  -- late) is already in the count: posting the variance would take it twice. Recount (security review H3).
  if exists (select 1 from public.stock_count_lines l join public.inventory_movements m
               on m.location_id = c.location_id and m.batch_id = l.batch_id
             where l.count_id = c.id and m.occurred_at <= l.counted_at and m.posted_at > l.counted_at) then
    raise exception 'A movement made before a line was counted reached the server after it: reject this count and recount'
      using errcode = 'HLC02';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('movement_type', 'count_variance', 'location_id', c.location_id, 'batch_id', l.batch_id,
                                               'quantity', l.counted_qty - l.balance_at_count) order by l.batch_id), '[]'::jsonb)
  into variances
  from public.stock_count_lines l where l.count_id = c.id and l.counted_qty <> l.balance_at_count;
  if jsonb_array_length(variances) > 0 then
    -- A variance needs a reason (spec §7.1; compliance review M1).
    if p_reason is null or length(btrim(p_reason)) not between 3 and 200 then
      raise exception 'Approving a count with a variance needs a reason of 3 to 200 characters' using errcode = 'HLV01';
    end if;
    -- At a quarantine location, or on a batch that is not Available, only the pharmacist in charge approves it
    -- (compliance review H2; decided 14 Dec 2026, provisional).
    if exists (select 1 from public.stock_count_lines l
               join public.stock_locations s on s.id = c.location_id
               join public.stock_batches b on b.id = l.batch_id
               where l.count_id = c.id and l.counted_qty <> l.balance_at_count and (s.kind = 'Quarantine' or b.status <> 'Available'))
       and not public.range_authorizer_qualifies(p_actor, org, c.premises_id, public.app_business_day()) then
      raise exception 'A variance at a quarantine location or on a blocked batch is approved only by the pharmacist in charge'
        using errcode = 'HLA01';
    end if;
    select p.posting_id into posted
    from public.post_stock_core('stock_count:' || c.id::text, 'stock_count', c.id::text, p_actor, btrim(p_reason), null, false, variances) p;
  end if;
  update public.stock_counts set status = 'Approved', decided_by = p_actor, decided_at = clock_timestamp(), posting_id = posted,
    decision_reason = case when p_reason is null or btrim(p_reason) = '' then null else btrim(p_reason) end
  where id = c.id;
  return query select posted, false;
end $$;

-- Rejects a submitted count, with a reason: nothing is posted; the location is free for a new sheet.
create function reject_stock_count(p_count uuid, p_actor uuid, p_reason text)
returns table (replayed boolean)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  org uuid := public.app_current_org();
  c public.stock_counts;
begin
  perform public.stock_count_actor(p_actor, org);
  select * into c from public.stock_counts s where s.id = p_count and s.organization_id = org for update;
  if c.id is null then
    raise exception 'No such count in this organization' using errcode = 'HLT01';
  end if;
  if c.status = 'Rejected' and c.decided_by = p_actor and c.decision_reason is not distinct from p_reason then
    return query select true;
    return;
  end if;
  if c.status <> 'Submitted' then
    raise exception 'The count is %, not submitted', c.status using errcode = 'HLC01';
  end if;
  perform public.stock_count_decider(c, p_actor);
  if p_reason is null or length(btrim(p_reason)) not between 3 and 200 then
    raise exception 'A rejection needs a reason of 3 to 200 characters' using errcode = 'HLV01';
  end if;
  update public.stock_counts set status = 'Rejected', decided_by = p_actor, decided_at = clock_timestamp(), decision_reason = p_reason where id = c.id;
  return query select false;
end $$;

-- Cancels an open sheet, with a reason: by whoever opened it, or an approver at the premises.
create function cancel_stock_count(p_count uuid, p_actor uuid, p_reason text)
returns table (replayed boolean)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  org uuid := public.app_current_org();
  c public.stock_counts;
begin
  perform public.stock_count_actor(p_actor, org);
  select * into c from public.stock_counts s where s.id = p_count and s.organization_id = org for update;
  if c.id is null then
    raise exception 'No such count in this organization' using errcode = 'HLT01';
  end if;
  if c.status = 'Cancelled' and c.decided_by = p_actor and c.decision_reason is not distinct from p_reason then
    return query select true;
    return;
  end if;
  if c.status <> 'Open' then
    raise exception 'The count is %, not open', c.status using errcode = 'HLC01';
  end if;
  if p_actor <> c.opened_by and not public.stock_count_approver(p_actor, org, c.premises_id) then
    raise exception 'Only whoever opened the count, or an approver at this premises, cancels it' using errcode = 'HLP01';
  end if;
  if p_reason is null or length(btrim(p_reason)) not between 3 and 200 then
    raise exception 'A cancellation needs a reason of 3 to 200 characters' using errcode = 'HLV01';
  end if;
  update public.stock_counts set status = 'Cancelled', decided_by = p_actor, decided_at = clock_timestamp(), decision_reason = p_reason where id = c.id;
  return query select false;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'open_stock_count(text, uuid, uuid)', 'record_count_line(uuid, uuid, numeric, uuid)', 'submit_stock_count(uuid, uuid)',
    'approve_stock_count(uuid, uuid, text)', 'reject_stock_count(uuid, uuid, text)', 'cancel_stock_count(uuid, uuid, text)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to hola_app', f);
  end loop;
  foreach f in array array['stock_count_approver(uuid, uuid, uuid)', 'stock_count_counter(uuid, uuid, uuid)', 'stock_count_actor(uuid, uuid)',
                           'stock_count_decider(stock_counts, uuid)'] loop
    execute format('revoke all on function %s from public', f);
  end loop;
end $$;

-- A count's variances are a posting of their own kind.
alter table stock_postings drop constraint stock_postings_document_type_check;
alter table stock_postings add constraint stock_postings_document_type_check check (document_type in
  ('opening_stock', 'purchase_receipt', 'adjustment', 'quarantine', 'release', 'sale', 'reversal', 'stock_count'));

-- One count, one posting (security review H2).
create unique index stock_postings_one_per_count on stock_postings (organization_id, document_id) where document_type = 'stock_count';

-- The body of post_stock (migration 0025), as post_stock_core: also accepting a stock_count posting, only for a
-- submitted count, exactly its variances. Only post_stock (below, which refuses stock_count) and
-- approve_stock_count call it; the app cannot (security review H2).
create function post_stock_core(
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
    when 'stock_count' then 'count_variance'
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

  -- A count's variances are posted only for a submitted count, exactly as its lines give them (counted minus the
  -- balance when each was counted), at its location (Step 2.5 PR B). approve_stock_count is what calls this.
  if p_document_type = 'stock_count' then
    if p_document_id !~ uuid_shape or not exists (
      select 1 from public.stock_counts c where c.id = p_document_id::uuid and c.organization_id = org and c.status = 'Submitted') then
      raise exception 'A count posting names a submitted count of this organization' using errcode = 'HLV01';
    end if;
    if (select coalesce(jsonb_agg(v order by v->>'batch_id'), '[]'::jsonb) from (
          select jsonb_build_object('movement_type', 'count_variance', 'location_id', c.location_id, 'batch_id', cl.batch_id,
                                    'quantity', (cl.counted_qty - cl.balance_at_count)::bigint) as v
          from public.stock_counts c join public.stock_count_lines cl on cl.count_id = c.id
          where c.id = p_document_id::uuid and cl.counted_qty <> cl.balance_at_count) s)
       is distinct from (select coalesce(jsonb_agg(x.value order by x.value->>'batch_id'), '[]'::jsonb) from jsonb_array_elements(lines) x) then
      raise exception 'A count posting has exactly the variances of its count' using errcode = 'HLV01';
    end if;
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
revoke all on function post_stock_core(text, text, text, uuid, text, timestamptz, boolean, jsonb) from public;

-- post_stock, the one the app calls: everything as before, except a count's variances, which only an approval posts.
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
begin
  if p_document_type = 'stock_count' then
    raise exception 'A count''s variances are posted only by approving the count' using errcode = 'HLV01';
  end if;
  -- The key prefix is the approval's: a posting cannot take it and leave the count unapprovable (re-review L-A).
  if starts_with(p_idempotency_key, 'stock_count:') then
    raise exception 'The idempotency key prefix stock_count: is reserved' using errcode = 'HLV01';
  end if;
  return query select * from public.post_stock_core(p_idempotency_key, p_document_type, p_document_id, p_actor, p_reason,
    p_occurred_at, p_allow_negative, p_lines);
end $$;

-- reverse_stock_posting (migration 0025), refusing to reverse a count.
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
  if starts_with(p_idempotency_key, 'stock_count:') then
    raise exception 'The idempotency key prefix stock_count: is reserved' using errcode = 'HLV01';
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
  -- A count's variances were approved by a second person: they are never reversed by one. A wrong count is
  -- corrected by a new count (compliance review of Step 2.5 PR B, H1).
  if original.document_type = 'stock_count' then
    raise exception 'A count is never reversed: correct it with a new count' using errcode = 'HLR01';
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
