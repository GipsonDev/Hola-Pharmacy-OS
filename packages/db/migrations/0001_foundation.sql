-- 0001_foundation: tenant boundary, premises, people, catalogue, append-only stock ledger, audit.
-- Spec references: §4 topology, §5 access, §6 catalogue, §7 ledger, §12 data model, §14.3 audit.
-- Rules enforced here, not only in application code:
--   * every tenant table carries organization_id and is protected by row-level security
--   * inventory_movements and audit_events are append-only (UPDATE/DELETE raise)
--   * stock_balances is a projection maintained from movements and can be rebuilt
--   * money is whole TZS (bigint), never floating point; timestamps are timestamptz (UTC)

create extension if not exists pgcrypto;

-- The API sets this per transaction: SET LOCAL app.organization_id = '<uuid>'
create or replace function app_current_org() returns uuid
language sql stable as $$
  select nullif(current_setting('app.organization_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------- tenants & premises
create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table legal_entities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  legal_name text not null,
  tin text,
  created_at timestamptz not null default now()
);

create type premises_category as enum ('Wholesale Pharmacy', 'Retail Pharmacy', 'ADDO');
create type licence_status as enum ('Evidence required', 'Pending verification', 'Verified', 'Expired / suspended');

create table premises (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  legal_entity_id uuid not null references legal_entities(id),
  code text not null,
  name text not null,
  category premises_category not null,
  status text not null default 'Active' check (status in ('Active', 'Inactive')),
  licence_status licence_status not null default 'Evidence required',
  licence_number text,
  licence_expiry date,
  pic_assignment text,
  -- Off by default; switched on only after professional sign-off (§4.3)
  selling_enabled boolean not null default false,
  region text,
  created_at timestamptz not null default now(),
  unique (organization_id, code)
);

create table warehouses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  legal_entity_id uuid not null references legal_entities(id),
  name text not null,
  authorization_status licence_status not null default 'Evidence required',
  created_at timestamptz not null default now()
);

-- A stock location belongs to exactly one premises or one warehouse
create table stock_locations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  premises_id uuid references premises(id),
  warehouse_id uuid references warehouses(id),
  name text not null,
  kind text not null check (kind in ('Store', 'Dispensary', 'Quarantine', 'Cold room', 'Receiving bay', 'In transit')),
  sellable boolean not null default true,
  check ((premises_id is null) <> (warehouse_id is null)),
  check (kind not in ('Quarantine', 'In transit') or sellable = false)
);

-- ---------------------------------------------------------------- people
create table users (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  full_name text not null,
  email text,
  status text not null default 'Active' check (status in ('Active', 'Suspended')),
  created_at timestamptz not null default now()
);

create type app_role as enum (
  'Owner', 'General Manager', 'Superintendent / PIC', 'PharmTech', 'Inventory Officer', 'Cashier', 'System Administrator'
);

create table role_assignments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  role app_role not null,
  premises_id uuid references premises(id),
  effective_from date not null default current_date,
  effective_to date
);

-- Professional designation is separate from the app role (§3.3)
create table professional_credentials (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  premises_id uuid not null references premises(id),
  designation text not null,
  registration_number text not null,
  issuing_authority text not null,
  status text not null check (status in ('Pending verification', 'Verified', 'Expired', 'Suspended')),
  expiry date not null,
  verified_on date,
  evidence_document_id uuid
);

-- ---------------------------------------------------------------- catalogue & rules
create table master_products (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  generic_name text not null,
  brand_name text,
  strength text,
  dosage_form text,
  route text,
  manufacturer text,
  registration_reference text,
  lifecycle text not null default 'Draft' check (lifecycle in ('Draft', 'Reviewed', 'Approved', 'Active', 'Suspended', 'Withdrawn')),
  base_unit text not null
);

create table product_packs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  product_id uuid not null references master_products(id),
  code text not null,
  label text not null,
  factor integer not null check (factor > 0),
  -- Manufacturer GTIN is preserved exactly; internal code is a separate namespace (§6.3)
  gtin text,
  internal_code text not null,
  unique (product_id, code)
);

create table regulatory_rule_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  product_id uuid not null references master_products(id),
  version integer not null check (version > 0),
  status text not null check (status in ('Draft', 'Pending review', 'Approved', 'Suspended')),
  permitted_categories premises_category[] not null,
  prescription_required boolean not null,
  controlled boolean not null default false,
  source_reference text not null,
  effective_from date not null,
  effective_to date,
  approved_by uuid references users(id),
  unique (product_id, version)
);

-- ---------------------------------------------------------------- batches & ledger
create table stock_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  product_id uuid not null references master_products(id),
  batch_number text not null,
  expiry date not null,
  manufacture_date date,
  status text not null default 'Available' check (status in ('Available', 'Quarantined', 'Recalled', 'Damaged', 'Suspended')),
  unit_cost_tzs bigint not null check (unit_cost_tzs >= 0),
  supplier_id uuid,
  goods_receipt_id uuid,
  unique (organization_id, product_id, batch_number)
);

create table inventory_movements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  movement_type text not null check (movement_type in (
    'purchase_receipt', 'transfer_dispatch', 'transfer_receipt', 'sale', 'customer_return',
    'supplier_return', 'adjustment', 'count_variance', 'quarantine', 'release', 'disposal', 'reversal'
  )),
  location_id uuid not null references stock_locations(id),
  batch_id uuid not null references stock_batches(id),
  -- Signed whole base units: positive in, negative out
  quantity integer not null check (quantity <> 0),
  reason text not null,
  source_document_type text not null,
  source_document_id text not null,
  actor_user_id uuid not null references users(id),
  -- Idempotency: one business event never posts twice (AC-18)
  idempotency_key text not null,
  reverses_movement_id uuid references inventory_movements(id),
  occurred_at timestamptz not null,
  posted_at timestamptz not null default now(),
  unique (organization_id, idempotency_key, batch_id, location_id)
);

create table stock_balances (
  organization_id uuid not null references organizations(id),
  location_id uuid not null references stock_locations(id),
  batch_id uuid not null references stock_batches(id),
  on_hand integer not null default 0,
  reserved integer not null default 0 check (reserved >= 0),
  updated_at timestamptz not null default now(),
  primary key (location_id, batch_id)
);

create table audit_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  actor_user_id uuid references users(id),
  actor_role app_role,
  premises_id uuid references premises(id),
  terminal_id text,
  action text not null,
  entity_type text not null,
  entity_id text not null,
  reason text,
  correlation_id text,
  before_hash text,
  after_hash text,
  -- Hash chain: each record stores the previous record's hash (tamper evidence, §14.3)
  previous_hash text,
  record_hash text not null,
  occurred_at timestamptz not null default now()
);

create table offline_sync_events (
  event_id uuid primary key,
  organization_id uuid not null references organizations(id),
  terminal_id text not null,
  sequence bigint not null,
  schema_version integer not null,
  event_type text not null,
  payload jsonb not null,
  status text not null check (status in ('accepted', 'accepted_with_exception', 'rejected', 'review_required')),
  outcome jsonb not null,
  received_at timestamptz not null default now(),
  unique (terminal_id, sequence)
);

-- ---------------------------------------------------------------- append-only guards
create or replace function forbid_mutation() returns trigger
language plpgsql as $$
begin
  raise exception '% is append-only: post a linked reversal instead of %', tg_table_name, tg_op
    using errcode = 'P0001';
end $$;

create trigger inventory_movements_append_only
  before update or delete on inventory_movements
  for each row execute function forbid_mutation();

create trigger audit_events_append_only
  before update or delete on audit_events
  for each row execute function forbid_mutation();

create trigger inventory_movements_no_truncate
  before truncate on inventory_movements
  for each statement execute function forbid_mutation();

-- ---------------------------------------------------------------- balance projection
create or replace function apply_movement_to_balance() returns trigger
language plpgsql as $$
begin
  insert into stock_balances (organization_id, location_id, batch_id, on_hand)
  values (new.organization_id, new.location_id, new.batch_id, new.quantity)
  on conflict (location_id, batch_id)
  do update set on_hand = stock_balances.on_hand + excluded.on_hand, updated_at = now();
  return new;
end $$;

create trigger inventory_movements_project_balance
  after insert on inventory_movements
  for each row execute function apply_movement_to_balance();

-- Rows where the projection disagrees with the ledger (must always be empty; checked nightly)
create or replace view stock_balance_drift as
  select coalesce(b.location_id, m.location_id) as location_id,
         coalesce(b.batch_id, m.batch_id) as batch_id,
         coalesce(b.on_hand, 0) as projected,
         coalesce(m.ledger_sum, 0) as ledger
  from stock_balances b
  full outer join (
    select location_id, batch_id, sum(quantity)::integer as ledger_sum
    from inventory_movements group by location_id, batch_id
  ) m using (location_id, batch_id)
  where coalesce(b.on_hand, 0) <> coalesce(m.ledger_sum, 0);

-- Negative projections are surfaced as exceptions, never silently accepted (§7.4)
create or replace view negative_stock_exceptions as
  select * from stock_balances where on_hand < 0;

-- ---------------------------------------------------------------- row-level security
do $$
declare t text;
begin
  foreach t in array array[
    'legal_entities', 'premises', 'warehouses', 'stock_locations', 'users', 'role_assignments',
    'professional_credentials', 'master_products', 'product_packs', 'regulatory_rule_versions',
    'stock_batches', 'inventory_movements', 'stock_balances', 'audit_events', 'offline_sync_events'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (organization_id = app_current_org()) with check (organization_id = app_current_org())',
      t
    );
  end loop;
end $$;

create index on inventory_movements (organization_id, batch_id, occurred_at);
create index on inventory_movements (source_document_type, source_document_id);
create index on stock_batches (organization_id, product_id, expiry);
create index on audit_events (organization_id, occurred_at);
