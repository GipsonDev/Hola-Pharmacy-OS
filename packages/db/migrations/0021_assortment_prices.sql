-- 0021 — Premises assortment, prices and tax codes (Phase 2 Step 2.3; V2.1 §3, §7; spec §6.2; ADR 0008)
--
-- Decided 8 Dec 2026:
-- * Every product carries a TRA tax code (A–E). A new product gets the provisional code of ADR 0008: D (exempt)
--   for medicines and medical supplies, A (18%) for other goods. It stays provisional until the Owner confirms
--   it (tax adviser, by 28 Feb 2027); changing a code or confirming it is the Owner's (an API rule) and audited.
-- * A premises stocks a product when it has an active assortment row; a product it does not stock is never
--   sold there (packages/rules productEligibility). Rows are never deleted: they are deactivated. Optional
--   stock levels are whole base units, min ≤ reorder point < max.
-- * Each pack has its own price in whole TZS (never derived from another pack). An organization price
--   (premises_id null) applies everywhere; a premises price overrides it at that premises until an entry
--   sends the premises back to the organization price (follows_organization).
-- * Price entries are never changed or deleted: a new entry starts today or later (Dar es Salaam business
--   day). The latest start on or before a day applies; for the same start the newest entry wins (a same-day
--   correction; packages/rules resolvePrice). An entry may be cancelled only before it starts.
-- * Who may change what is a rule in packages/rules (canManageAssortment, canManagePrices, canSetTaxCode),
--   checked by the API; the database guarantees the shape and the organization of every link.

-- ---------------------------------------------------------------- tax codes
alter table master_products
  add column tax_code text not null default 'A' check (tax_code in ('A', 'B', 'C', 'D', 'E')),
  add column tax_code_confirmed_by uuid references users(id),
  add column tax_code_confirmed_at timestamptz;
alter table master_products add constraint master_products_tax_confirmed check (
  (tax_code_confirmed_by is null) = (tax_code_confirmed_at is null));

-- Existing products get the provisional code of their category (ADR 0008). The product trigger is off for
-- this one statement: the backfill is not a product change (no revision, and withdrawn products get it too).
alter table master_products disable trigger master_products_checks;
update master_products set tax_code = case when category in ('Medicine', 'Medical supply') then 'D' else 'A' end;
alter table master_products enable trigger master_products_checks;

create function master_product_tax_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'INSERT' then
    -- The provisional code of the category (ADR 0008); confirmed later by the Owner.
    new.tax_code := case when new.category in ('Medicine', 'Medical supply') then 'D' else 'A' end;
    new.tax_code_confirmed_by := null;
    new.tax_code_confirmed_at := null;
    return new;
  end if;
  -- A Draft product whose category changes while its code is still provisional takes the new category's code.
  if new.category is distinct from old.category and new.tax_code = old.tax_code and old.tax_code_confirmed_by is null then
    new.tax_code := case when new.category in ('Medicine', 'Medical supply') then 'D' else 'A' end;
  end if;
  -- Confirming names who confirmed; the time is the server's. Each change of the code says again whether it
  -- is confirmed (the API sends both together).
  -- A new code is never credited to whoever confirmed the old one (security review): it is provisional until
  -- confirmed again, in a separate statement.
  if new.tax_code is distinct from old.tax_code and new.tax_code_confirmed_by is not distinct from old.tax_code_confirmed_by then
    new.tax_code_confirmed_by := null;
  end if;
  if new.tax_code is distinct from old.tax_code or new.tax_code_confirmed_by is distinct from old.tax_code_confirmed_by then
    if new.tax_code_confirmed_by is not null and not exists (
         select 1 from public.users u where u.id = new.tax_code_confirmed_by and u.organization_id = new.organization_id) then
      raise exception 'User belongs to another organization' using errcode = 'insufficient_privilege';
    end if;
    new.tax_code_confirmed_at := case when new.tax_code_confirmed_by is null then null else clock_timestamp() end;
  else
    new.tax_code_confirmed_at := old.tax_code_confirmed_at;
  end if;
  return new;
end $$;

-- Fires after master_products_checks (triggers run in name order), which already refuses withdrawn products.
create trigger master_products_tax before insert or update on master_products
  for each row execute function master_product_tax_checks();

grant update (tax_code, tax_code_confirmed_by) on master_products to hola_app;

-- ---------------------------------------------------------------- assortment
create table premises_assortments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  premises_id uuid not null references premises(id),
  product_id uuid not null references master_products(id),
  active boolean not null default true,
  min_qty integer check (min_qty >= 0),
  reorder_point integer check (reorder_point >= 0),
  max_qty integer check (max_qty > 0),
  revision integer not null default 1,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  updated_by uuid references users(id),
  updated_at timestamptz not null default now(),
  unique (premises_id, product_id),
  check ((min_qty is null or reorder_point is null or min_qty <= reorder_point)
     and (reorder_point is null or max_qty is null or reorder_point < max_qty)
     and (min_qty is null or max_qty is null or min_qty <= max_qty))
);
create index on premises_assortments (organization_id, premises_id, active);
create index on premises_assortments (organization_id, product_id);

alter table premises_assortments enable row level security;
alter table premises_assortments force row level security;
create policy tenant_isolation on premises_assortments
  using (organization_id = app_current_org()) with check (organization_id = app_current_org());

create function premises_assortment_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  lifecycle text;
begin
  if tg_op = 'UPDATE' and (new.organization_id is distinct from old.organization_id or new.premises_id is distinct from old.premises_id
       or new.product_id is distinct from old.product_id or new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at) then
    raise exception 'An assortment row''s premises, product and creator cannot change' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.premises p where p.id = new.premises_id and p.organization_id = new.organization_id) then
    raise exception 'Premises belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  select m.lifecycle into lifecycle from public.master_products m where m.id = new.product_id and m.organization_id = new.organization_id;
  if not found then
    raise exception 'Product belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  -- A withdrawn product is never stocked again (it may still be deactivated).
  if lifecycle = 'Withdrawn' and new.active and (tg_op = 'INSERT' or not old.active) then
    raise exception 'A withdrawn product cannot be added to an assortment' using errcode = 'check_violation';
  end if;
  if (tg_op = 'INSERT' and not exists (select 1 from public.users u where u.id = new.created_by and u.organization_id = new.organization_id))
     or (new.updated_by is not null and (tg_op = 'INSERT' or new.updated_by is distinct from old.updated_by)
         and not exists (select 1 from public.users u where u.id = new.updated_by and u.organization_id = new.organization_id)) then
    raise exception 'User belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if tg_op = 'INSERT' then
    new.revision := 1;
    new.updated_by := null;
    new.created_at := clock_timestamp();
    new.updated_at := new.created_at;
  else
    if public.app_current_org() is not null and new.updated_by is null then
      raise exception 'A change names who made it' using errcode = 'check_violation';
    end if;
    new.revision := old.revision + 1;
    new.updated_at := clock_timestamp();
  end if;
  return new;
end $$;

create trigger premises_assortments_checks before insert or update on premises_assortments
  for each row execute function premises_assortment_checks();
-- Rows are deactivated, never deleted, not even by the database owner (security review of Step 2.3).
create trigger premises_assortments_no_delete before delete on premises_assortments
  for each row execute function forbid_mutation();
create trigger premises_assortments_no_truncate before truncate on premises_assortments
  for each statement execute function forbid_mutation();

revoke insert, update, delete on premises_assortments from hola_app;
grant select on premises_assortments to hola_app;
grant insert (organization_id, premises_id, product_id, active, min_qty, reorder_point, max_qty, created_by) on premises_assortments to hola_app;
grant update (active, min_qty, reorder_point, max_qty, updated_by) on premises_assortments to hola_app;

-- ---------------------------------------------------------------- prices
create table price_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  -- null: the organization price, for every premises without its own
  premises_id uuid references premises(id),
  product_id uuid not null references master_products(id),
  pack_id uuid not null references product_packs(id),
  -- Whole TZS (non-negotiable 2); null only when the entry sends a premises back to the organization price
  price_tzs bigint check (price_tzs between 1 and 1000000000),
  follows_organization boolean not null default false,
  effective_from date not null,
  status text not null default 'Active' check (status in ('Active', 'Cancelled')),
  reason text check (reason is null or length(trim(reason)) between 1 and 200),
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  cancelled_by uuid references users(id),
  cancelled_at timestamptz,
  check (case when follows_organization then price_tzs is null and premises_id is not null else price_tzs is not null end),
  check ((status = 'Cancelled') = (cancelled_by is not null and cancelled_at is not null))
);
create index on price_entries (organization_id, pack_id, premises_id, effective_from);
create index on price_entries (organization_id, premises_id, product_id);

alter table price_entries enable row level security;
alter table price_entries force row level security;
create policy tenant_isolation on price_entries
  using (organization_id = app_current_org()) with check (organization_id = app_current_org());

create function price_entry_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  pack public.product_packs%rowtype;
  lifecycle text;
begin
  if tg_op = 'INSERT' then
    select * into pack from public.product_packs where id = new.pack_id;
    if not found or pack.organization_id <> new.organization_id then
      raise exception 'Pack belongs to another organization' using errcode = 'insufficient_privilege';
    end if;
    if pack.retired_on is not null then
      raise exception 'A retired pack gets no new price' using errcode = 'check_violation';
    end if;
    new.product_id := pack.product_id;
    select m.lifecycle into lifecycle from public.master_products m where m.id = pack.product_id;
    if lifecycle = 'Withdrawn' then
      raise exception 'A withdrawn product gets no new price' using errcode = 'check_violation';
    end if;
    if new.premises_id is not null and not exists (
         select 1 from public.premises p where p.id = new.premises_id and p.organization_id = new.organization_id) then
      raise exception 'Premises belongs to another organization' using errcode = 'insufficient_privilege';
    end if;
    if not exists (select 1 from public.users u where u.id = new.created_by and u.organization_id = new.organization_id) then
      raise exception 'User belongs to another organization' using errcode = 'insufficient_privilege';
    end if;
    -- History is never rewritten: a price starts today or later.
    if new.effective_from < public.app_business_day() then
      raise exception 'A price starts today or later' using errcode = 'check_violation';
    end if;
    if new.status <> 'Active' or new.cancelled_by is not null or new.cancelled_at is not null then
      raise exception 'A new price entry is active' using errcode = 'check_violation';
    end if;
    new.created_at := clock_timestamp();
    return new;
  end if;

  -- The only change: cancelling an entry that has not started.
  if new.organization_id is distinct from old.organization_id or new.premises_id is distinct from old.premises_id
     or new.product_id is distinct from old.product_id or new.pack_id is distinct from old.pack_id
     or new.price_tzs is distinct from old.price_tzs or new.follows_organization is distinct from old.follows_organization
     or new.effective_from is distinct from old.effective_from or new.reason is distinct from old.reason
     or new.created_by is distinct from old.created_by or new.created_at is distinct from old.created_at then
    raise exception 'A price entry never changes: add a new one' using errcode = 'check_violation';
  end if;
  if not (old.status = 'Active' and new.status = 'Cancelled') then
    raise exception 'A price entry can only be cancelled' using errcode = 'check_violation';
  end if;
  if old.effective_from <= public.app_business_day() then
    raise exception 'A price that has started cannot be cancelled' using errcode = 'check_violation';
  end if;
  if new.cancelled_by is null or not exists (
       select 1 from public.users u where u.id = new.cancelled_by and u.organization_id = new.organization_id) then
    raise exception 'A cancellation names who cancelled, in this organization' using errcode = 'insufficient_privilege';
  end if;
  new.cancelled_at := clock_timestamp();
  return new;
end $$;

create trigger price_entries_checks before insert or update on price_entries
  for each row execute function price_entry_checks();
-- Price history is what past sales relied on: never deleted, not even by the database owner (security review).
create trigger price_entries_no_delete before delete on price_entries
  for each row execute function forbid_mutation();
create trigger price_entries_no_truncate before truncate on price_entries
  for each statement execute function forbid_mutation();

revoke insert, update, delete on price_entries from hola_app;
grant select on price_entries to hola_app;
grant insert (organization_id, premises_id, pack_id, price_tzs, follows_organization, effective_from, reason, created_by) on price_entries to hola_app;
grant update (status, cancelled_by) on price_entries to hola_app;
