-- 0019 — Catalogue: products and pack hierarchy (Phase 2 Step 2.1; spec §6; AC-09)
--
-- Decided 7 Dec 2026:
-- * One pharmacist (a Superintendent / PIC with a valid Pharmacist credential) reviews and approves, as two
--   recorded steps; only the Owner makes an Approved product Active; the Owner or a pharmacist suspends or
--   withdraws. Who may move a product is a rule in packages/rules (lifecycleMoves), checked by the API; the
--   database guarantees the shape: allowed moves only, who reviewed / approved / suspended, set times.
-- * From Approved on, a product's clinical and registration identity (generic name, strength, dosage form,
--   route, base unit, registration reference, manufacturer, category; the last three added by the compliance
--   review) is frozen, and so is every pack factor: retire the pack and add a new one. Withdrawn is final.
--   After approval only a pharmacist edits the rest (brand, storage, pack labels, GTINs): an API rule.
-- * Demo products (seed data) never get past Reviewed: they are never approved or sold.
-- * Any change to a Reviewed product (its details or packs) sends it back to Draft: what is approved is
--   exactly what was reviewed. Every change bumps `revision`, so a pharmacist's review or approval applies
--   only to the revision they looked at (the API compares it).
-- * GTINs are kept exactly as supplied (digits, GTIN-8/12/13/14; the check digit is a rule in
--   packages/rules); the internal code is a separate, non-numeric namespace: P000123-BOX (§6.3).
-- * Products and packs are never deleted; packs are retired.

-- ---------------------------------------------------------------- products
create sequence master_products_number_seq;

alter table master_products
  add column product_number bigint not null default nextval('master_products_number_seq') unique,
  add column category text not null default 'Medicine' check (category in ('Medicine', 'Medical supply', 'Cosmetic', 'Other')),
  add column storage text,
  add column demo boolean not null default false,
  add column revision integer not null default 1,
  add column created_by uuid references users(id),
  add column created_at timestamptz not null default now(),
  add column updated_at timestamptz not null default now(),
  add column reviewed_by uuid references users(id),
  add column reviewed_at timestamptz,
  add column approved_by uuid references users(id),
  add column approved_at timestamptz,
  add column suspended_by uuid references users(id),
  add column suspended_at timestamptz,
  -- In which capacity the suspension was made: a pharmacist's is lifted only by a pharmacist (spec §5).
  add column suspended_as text check (suspended_as in ('Owner', 'Pharmacist'));
alter sequence master_products_number_seq owned by master_products.product_number;

-- NOT VALID: products created by earlier test runs have unchecked text. New and changed rows are checked.
alter table master_products add constraint master_products_text check (
  length(trim(generic_name)) between 1 and 120
  and (brand_name is null or length(trim(brand_name)) between 1 and 120)
  and (strength is null or length(trim(strength)) between 1 and 60)
  and (dosage_form is null or length(trim(dosage_form)) between 1 and 60)
  and (route is null or length(trim(route)) between 1 and 60)
  and (manufacturer is null or length(trim(manufacturer)) between 1 and 120)
  and (registration_reference is null or length(trim(registration_reference)) between 1 and 60)
  and (storage is null or length(trim(storage)) between 1 and 120)
  and length(trim(base_unit)) between 1 and 30) not valid;
alter table master_products add constraint master_products_lifecycle_complete check (
  (lifecycle not in ('Reviewed', 'Approved', 'Active', 'Suspended') or (reviewed_by is not null and reviewed_at is not null))
  and (lifecycle not in ('Approved', 'Active', 'Suspended') or (approved_by is not null and approved_at is not null))
  and (lifecycle <> 'Suspended' or (suspended_by is not null and suspended_at is not null and suspended_as is not null))) not valid;

create index on master_products (organization_id, lifecycle);
create index on master_products (organization_id, lower(generic_name));

create function master_product_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  clinical_changed boolean;
  detail_changed boolean;
  api boolean := public.app_current_org() is not null;
begin
  if new.created_by is not null and (tg_op = 'INSERT' or new.created_by is distinct from old.created_by) and not exists (
       select 1 from public.users u where u.id = new.created_by and u.organization_id = new.organization_id) then
    raise exception 'Creator belongs to another organization' using errcode = 'insufficient_privilege';
  end if;

  if tg_op = 'INSERT' then
    if api and new.lifecycle <> 'Draft' then
      raise exception 'A new product starts as Draft' using errcode = 'check_violation';
    end if;
    -- Through the API a product always names its creator (the database owner's seed and tests may not).
    if api and new.created_by is null then
      raise exception 'A new product names its creator' using errcode = 'check_violation';
    end if;
    new.revision := 1;
    new.created_at := clock_timestamp();
    new.updated_at := new.created_at;
    return new;
  end if;

  if new.organization_id is distinct from old.organization_id or new.product_number is distinct from old.product_number
     or new.created_by is distinct from old.created_by or new.created_at is distinct from old.created_at
     or new.demo is distinct from old.demo then
    raise exception 'A product''s organization, number, creator and demo label cannot change' using errcode = 'check_violation';
  end if;
  if old.lifecycle = 'Withdrawn' then
    raise exception 'A withdrawn product cannot change' using errcode = 'check_violation';
  end if;

  clinical_changed := new.generic_name is distinct from old.generic_name or new.strength is distinct from old.strength
    or new.dosage_form is distinct from old.dosage_form or new.route is distinct from old.route
    or new.base_unit is distinct from old.base_unit or new.registration_reference is distinct from old.registration_reference
    or new.manufacturer is distinct from old.manufacturer or new.category is distinct from old.category;
  detail_changed := clinical_changed or new.brand_name is distinct from old.brand_name or new.storage is distinct from old.storage;
  if clinical_changed and old.lifecycle not in ('Draft', 'Reviewed') then
    raise exception 'An approved product''s clinical details are frozen' using errcode = 'check_violation';
  end if;
  -- What is approved is what was reviewed: any edit sends a Reviewed product back to Draft.
  if detail_changed and old.lifecycle = 'Reviewed' and new.lifecycle = 'Reviewed' then
    new.lifecycle := 'Draft';
  end if;

  -- Who did what is set by the move, and only by the move; times are the server's.
  if new.lifecycle is distinct from old.lifecycle then
    if (old.lifecycle, new.lifecycle) not in (
         ('Draft', 'Reviewed'), ('Reviewed', 'Draft'), ('Reviewed', 'Approved'), ('Approved', 'Active'),
         ('Active', 'Suspended'), ('Suspended', 'Active'),
         ('Draft', 'Withdrawn'), ('Reviewed', 'Withdrawn'), ('Approved', 'Withdrawn'), ('Active', 'Withdrawn'), ('Suspended', 'Withdrawn')) then
      raise exception 'A product cannot move from % to %', old.lifecycle, new.lifecycle using errcode = 'check_violation';
    end if;
  end if;
  if new.demo and new.lifecycle in ('Approved', 'Active', 'Suspended') then
    raise exception 'A demo product is never approved or sold' using errcode = 'check_violation';
  end if;
  if new.lifecycle = 'Reviewed' and old.lifecycle = 'Draft' then
    if new.reviewed_by is null then raise exception 'A review names its reviewer' using errcode = 'check_violation'; end if;
    new.reviewed_at := clock_timestamp();
  elsif new.lifecycle = 'Draft' then
    new.reviewed_by := null;
    new.reviewed_at := null;
  else
    new.reviewed_by := old.reviewed_by;
    new.reviewed_at := old.reviewed_at;
  end if;
  if new.lifecycle = 'Approved' and old.lifecycle = 'Reviewed' then
    if new.approved_by is null then raise exception 'An approval names its approver' using errcode = 'check_violation'; end if;
    new.approved_at := clock_timestamp();
  else
    new.approved_by := old.approved_by;
    new.approved_at := old.approved_at;
  end if;
  if new.lifecycle = 'Suspended' and old.lifecycle = 'Active' then
    if new.suspended_by is null or new.suspended_as is null then raise exception 'A suspension names who suspended, and as what' using errcode = 'check_violation'; end if;
    new.suspended_at := clock_timestamp();
  elsif new.lifecycle = 'Suspended' then
    new.suspended_by := old.suspended_by;
    new.suspended_at := old.suspended_at;
    new.suspended_as := old.suspended_as;
  else
    new.suspended_by := null;
    new.suspended_at := null;
    new.suspended_as := null;
  end if;
  if (new.reviewed_by is not null and new.reviewed_by is distinct from old.reviewed_by
        and not exists (select 1 from public.users u where u.id = new.reviewed_by and u.organization_id = new.organization_id))
     or (new.approved_by is not null and new.approved_by is distinct from old.approved_by
        and not exists (select 1 from public.users u where u.id = new.approved_by and u.organization_id = new.organization_id))
     or (new.suspended_by is not null and new.suspended_by is distinct from old.suspended_by
        and not exists (select 1 from public.users u where u.id = new.suspended_by and u.organization_id = new.organization_id)) then
    raise exception 'User belongs to another organization' using errcode = 'insufficient_privilege';
  end if;

  new.revision := old.revision + 1;
  new.updated_at := clock_timestamp();
  return new;
end $$;

create trigger master_products_checks before insert or update on master_products
  for each row execute function master_product_checks();

-- Default privileges (0002) gave the API select, insert on every column, and 0002 granted update and
-- delete outright: narrow both to what the API sets. lifecycle keeps its default on insert (Draft);
-- demo is set only by the database owner (the demo seed).
revoke insert, update, delete on master_products from hola_app;
grant insert (organization_id, generic_name, brand_name, strength, dosage_form, route, manufacturer, registration_reference,
              category, storage, base_unit, created_by)
  on master_products to hola_app;
grant update (generic_name, brand_name, strength, dosage_form, route, manufacturer, registration_reference, category, storage,
              base_unit, lifecycle, reviewed_by, approved_by, suspended_by, suspended_as, updated_at)
  on master_products to hola_app;

-- ---------------------------------------------------------------- packs
alter table product_packs
  add column retired_on date,
  add column created_at timestamptz not null default now();

-- A pack code is reused only after the old pack is retired.
alter table product_packs drop constraint product_packs_product_id_code_key;
create unique index product_packs_code_in_use on product_packs (product_id, code) where retired_on is null;
create unique index product_packs_internal_code on product_packs (organization_id, internal_code);
-- One GTIN identifies one pack in use within the organization.
create unique index product_packs_gtin_in_use on product_packs (organization_id, gtin) where gtin is not null and retired_on is null;

alter table product_packs add constraint product_packs_shape check (
  code ~ '^[A-Z0-9][A-Z0-9-]{0,11}$'
  and length(trim(label)) between 1 and 60
  and (gtin is null or gtin ~ '^([0-9]{8}|[0-9]{12}|[0-9]{13}|[0-9]{14})$')
  -- Internal codes are never numeric, so one can never be taken for a GS1 GTIN (§6.3).
  and internal_code ~ '^P[0-9]{6,}-[A-Z0-9][A-Z0-9-]{0,11}(-[0-9]{1,3})?$') not valid;

create function product_pack_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  product public.master_products%rowtype;
begin
  select * into product from public.master_products where id = new.product_id;
  if not found or product.organization_id <> new.organization_id then
    raise exception 'Product belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if product.lifecycle = 'Withdrawn' then
    raise exception 'A withdrawn product''s packs cannot change' using errcode = 'check_violation';
  end if;

  if tg_op = 'UPDATE' then
    if new.product_id is distinct from old.product_id or new.organization_id is distinct from old.organization_id
       or new.code is distinct from old.code or new.internal_code is distinct from old.internal_code
       or new.created_at is distinct from old.created_at then
      raise exception 'A pack''s product, code and internal code cannot change' using errcode = 'check_violation';
    end if;
    if old.retired_on is not null then
      raise exception 'A retired pack cannot change' using errcode = 'check_violation';
    end if;
    if new.factor is distinct from old.factor and product.lifecycle not in ('Draft', 'Reviewed') then
      raise exception 'An approved product''s pack factors are frozen: retire the pack and add a new one' using errcode = 'check_violation';
    end if;
  else
    new.created_at := clock_timestamp();
  end if;
  if new.retired_on is not null and public.app_current_org() is not null and (tg_op = 'INSERT' or old.retired_on is null) then
    new.retired_on := public.app_business_day();
  end if;
  return new;
end $$;

create trigger product_packs_checks before insert or update on product_packs
  for each row execute function product_pack_checks();

-- Any pack change touches its product: the revision moves on, and a Reviewed product goes back to Draft
-- when the packs that were reviewed change in any way (added, retired, a new factor, label or GTIN).
create function product_pack_touch() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  update public.master_products
     set lifecycle = case
           when lifecycle = 'Reviewed' and (tg_op = 'INSERT' or new.factor is distinct from old.factor or new.retired_on is distinct from old.retired_on
                or new.label is distinct from old.label or new.gtin is distinct from old.gtin)
           then 'Draft' else lifecycle end,
         updated_at = clock_timestamp()
   where id = new.product_id;
  return null;
end $$;

create trigger product_packs_touch after insert or update on product_packs
  for each row execute function product_pack_touch();

revoke insert, update, delete on product_packs from hola_app;
grant insert (organization_id, product_id, code, label, factor, gtin, internal_code) on product_packs to hola_app;
grant update (label, factor, gtin, retired_on) on product_packs to hola_app;
