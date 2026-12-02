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

grant usage on schema public to hola_app;
grant select, insert, update, delete on all tables in schema public to hola_app;
grant usage, select on all sequences in schema public to hola_app;
alter default privileges in schema public grant select, insert, update, delete on tables to hola_app;
alter default privileges in schema public grant usage, select on sequences to hola_app;
-- The migrator's bookkeeping is not the application's business.
revoke all on table schema_migrations from hola_app;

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

-- Password lockout (Better Auth has none for passwords): 5 failures lock the account
-- for 15 minutes. Unlocked by time, by an Owner/GM, or (Owner) by MFA recovery.
create table auth.login_failure (
  user_id uuid primary key references auth."user"(id) on delete cascade,
  failed_count integer not null default 0,
  locked_until timestamptz,
  last_failed_at timestamptz not null default now()
);

grant select, insert, update, delete on all tables in schema auth to hola_app;

-- ---------------------------------------------------------------- link to tenant users
alter table users add column auth_user_id uuid unique references auth."user"(id) on delete set null;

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
