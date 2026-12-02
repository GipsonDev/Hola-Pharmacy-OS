-- 0002 — Authentication (ADR 0004, Phase 1 Step 1.2)
--
-- * hola_app: the group role the API's login role (hola_api) is granted. No login, no
--   superuser, no BYPASSRLS: row-level security applies to everything the API does.
-- * auth schema: Better Auth's identity tables. Sign-in happens before the tenant is
--   known, so these are not tenant-scoped and have no row-level security.
-- * users.auth_user_id links a tenant-scoped user to their login identity.
-- * app_login_context(): the one narrow way to go from a login identity to its
--   organization before a tenant context exists.

-- The SECURITY DEFINER function below reads public.users, which has FORCE ROW LEVEL
-- SECURITY. It only works if the role that owns it (the role running migrations)
-- bypasses RLS. Fail loudly instead of creating a function that silently finds nobody.
do $$
begin
  if not exists (select from pg_roles where rolname = current_user and (rolsuper or rolbypassrls)) then
    raise exception 'Migration role % must be SUPERUSER or have BYPASSRLS (see docs/guides/00-local-setup.md, database roles)', current_user;
  end if;
end $$;

-- ---------------------------------------------------------------- application role
do $$
begin
  if not exists (select from pg_roles where rolname = 'hola_app') then
    create role hola_app nologin nosuperuser nobypassrls;
  end if;
end $$;

-- Least privilege, table by table. Future tables get SELECT and INSERT only by default:
-- UPDATE and DELETE must be granted on purpose in the migration that creates them.
grant usage on schema public to hola_app;
grant select, insert, update, delete on
  legal_entities, premises, warehouses, stock_locations, users, role_assignments,
  professional_credentials, master_products, product_packs, regulatory_rule_versions,
  stock_batches
to hola_app;
-- Append-only: the API may add rows, never change or remove them (triggers also refuse).
grant select, insert on inventory_movements, audit_events to hola_app;
-- Sync outcomes are recorded once and may be moved to review; never deleted.
grant select, insert, update on offline_sync_events to hola_app;
-- Balances change only through movements (the trigger below), never directly.
grant select on stock_balances, stock_balance_drift, negative_stock_exceptions to hola_app;
-- Organizations: read and rename your own (row-level security below). Creating one, and setting
-- its login code (which every staff login depends on), is a database-owner task.
grant select on organizations to hola_app;
grant update (name) on organizations to hola_app;
grant usage, select on all sequences in schema public to hola_app;
alter default privileges in schema public grant select, insert on tables to hola_app;
alter default privileges in schema public grant usage, select on sequences to hola_app;
-- (schema_migrations, the migrator's bookkeeping, is deliberately not granted.)

-- organizations was the one tenant table without row-level security in 0001.
alter table organizations enable row level security;
alter table organizations force row level security;
create policy tenant_isolation on organizations using (id = app_current_org()) with check (id = app_current_org());

-- The balance projection is written by the movement trigger, not by the API role, which
-- has no write access to stock_balances: the trigger runs with its owner's rights. Because
-- the owner bypasses row-level security, the trigger itself refuses a movement that names a
-- location, batch or actor of another organization (foreign keys only check that ids exist).
create or replace function apply_movement_to_balance() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not exists (select 1 from public.stock_locations where id = new.location_id and organization_id = new.organization_id)
     or not exists (select 1 from public.stock_batches where id = new.batch_id and organization_id = new.organization_id)
     or (new.actor_user_id is not null
         and not exists (select 1 from public.users where id = new.actor_user_id and organization_id = new.organization_id))
     or (new.reverses_movement_id is not null
         and not exists (select 1 from public.inventory_movements where id = new.reverses_movement_id and organization_id = new.organization_id))
  then
    raise exception 'Movement refers to a location, batch, user or movement of another organization'
      using errcode = 'insufficient_privilege';
  end if;
  insert into public.stock_balances (organization_id, location_id, batch_id, on_hand)
  values (new.organization_id, new.location_id, new.batch_id, new.quantity)
  on conflict (location_id, batch_id)
  do update set on_hand = stock_balances.on_hand + excluded.on_hand, updated_at = now();
  return new;
end $$;
revoke execute on function apply_movement_to_balance() from public;

-- These views read stock_balances and inventory_movements. Run them with the caller's
-- rights, so row-level security applies (a view runs as its owner by default, and the owner
-- bypasses RLS: every tenant's rows would be visible).
alter view stock_balance_drift set (security_invoker = true);
alter view negative_stock_exceptions set (security_invoker = true);

-- ---------------------------------------------------------------- auth schema (Better Auth)
create schema auth;
grant usage on schema auth to hola_app;
alter default privileges in schema auth grant select, insert, update, delete on tables to hola_app;

create table auth."user" (
  id uuid primary key,
  name text not null,
  email text not null unique,
  email_verified boolean not null default false,
  image text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  username text unique,
  display_username text,
  two_factor_enabled boolean default false
);

create table auth.session (
  id uuid primary key,
  expires_at timestamptz not null,
  token text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null,
  ip_address text,
  user_agent text,
  user_id uuid not null references auth."user"(id) on delete cascade
);
create index on auth.session (user_id);

create table auth.account (
  id uuid primary key,
  account_id text not null,
  provider_id text not null,
  user_id uuid not null references auth."user"(id) on delete cascade,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  password text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null
);
create index on auth.account (user_id);

create table auth.verification (
  id uuid primary key,
  identifier text not null,
  value text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on auth.verification (identifier);

create table auth.two_factor (
  id uuid primary key,
  secret text not null,
  backup_codes text not null,
  user_id uuid not null references auth."user"(id) on delete cascade,
  verified boolean default true,
  failed_verification_count integer default 0,
  locked_until timestamptz
);
create index on auth.two_factor (user_id);

create table auth.rate_limit (
  id uuid primary key,
  key text not null unique,
  count integer not null,
  last_request bigint not null
);

-- Password lockout (Better Auth has none for passwords): each attempt is counted before
-- the password is checked, so parallel guesses cannot race past it; 5 attempts without a
-- success lock the account for 15 minutes. Unlocked by time, by an Owner/GM, or (Owner)
-- by MFA recovery.
create table auth.login_failure (
  user_id uuid primary key references auth."user"(id) on delete cascade,
  failed_count integer not null default 0,
  locked_until timestamptz,
  last_failed_at timestamptz not null default now()
);

-- Owner MFA recovery has its own counter, so attacking recovery cannot lock the Owner's
-- normal TOTP sign-in (Better Auth's two_factor lock). 5 failures lock recovery for 1 hour.
create table auth.mfa_recovery_failure (
  user_id uuid primary key references auth."user"(id) on delete cascade,
  failed_count integer not null default 0,
  locked_until timestamptz,
  last_failed_at timestamptz not null default now()
);

grant select, insert, update, delete on all tables in schema auth to hola_app;

-- Owner break-glass (ADR 0004): run only by the database owner with `pnpm db:break-glass`.
-- The API role cannot read or change this log.
create table auth.break_glass_log (
  id uuid primary key default gen_random_uuid(),
  target_auth_user_id uuid not null references auth."user"(id),
  user_id uuid not null,
  organization_id uuid not null,
  reason text not null check (length(trim(reason)) >= 10),
  database_role text not null default current_user,
  operator text not null,
  created_at timestamptz not null default now()
);
revoke all on auth.break_glass_log from hola_app;

-- ---------------------------------------------------------------- link to tenant users
alter table users add column auth_user_id uuid unique references auth."user"(id) on delete set null;

-- Staff numbers are unique per organization (ADR 0004): the stored login is
-- "<login_code>.<staff number>", e.g. "hola.mlg-0042", so two organizations can use the same number.
alter table organizations add column login_code text unique check (login_code ~ '^[a-z0-9]{2,12}$');

-- Once set, a login code never changes: every staff login of the organization contains it, and a
-- freed code could be claimed by another organization. Applies to every role, the owner included.
create function forbid_login_code_change() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if old.login_code is not null and new.login_code is distinct from old.login_code then
    raise exception 'An organization''s login code cannot change once set (staff logins depend on it)'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger organizations_login_code_immutable
  before update of login_code on organizations
  for each row execute function forbid_login_code_change();

-- ---------------------------------------------------------------- login context
-- Returns only what the API needs to pick the tenant: no names, no roles, no other rows.
create function app_login_context(p_auth_user_id uuid)
returns table (user_id uuid, organization_id uuid, status text)
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select u.id, u.organization_id, u.status
  from public.users u
  where u.auth_user_id = p_auth_user_id
$$;

revoke execute on function app_login_context(uuid) from public;
grant execute on function app_login_context(uuid) to hola_app;
