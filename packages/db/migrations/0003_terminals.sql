-- 0003 — POS terminals: enrolment, device identity, revocation (ADR 0004 §2, Step 1.2 PR C)
--
-- A terminal is registered by an Owner/GM for one premises and register, then enrolled once
-- with a single-use code: the device sends the public half of a non-extractable WebCrypto
-- key pair. Afterwards it proves itself by signing a one-time challenge and receives a
-- 15-minute token. Revocation is checked in the database on every terminal request.

create table terminals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  premises_id uuid not null references premises(id),
  register_code text not null check (register_code ~ '^[A-Za-z0-9-]{1,20}$'),
  label text not null check (length(trim(label)) between 1 and 80),
  -- Public JWK (EC P-256) set at enrolment; never a private key.
  public_key jsonb,
  status text not null default 'pending' check (status in ('pending', 'active', 'revoked')),
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  enrolled_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references users(id),
  revoked_reason text,
  check ((status = 'pending') = (public_key is null) or status = 'revoked'),
  check ((status = 'revoked') = (revoked_at is not null))
);
create index on terminals (organization_id, premises_id);

create table terminal_enrolment_codes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  terminal_id uuid not null references terminals(id),
  -- SHA-256 of the normalised code; the code itself is shown once and never stored.
  code_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['terminals', 'terminal_enrolment_codes'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (organization_id = app_current_org()) with check (organization_id = app_current_org())',
      t
    );
  end loop;
end $$;

-- Registered and revoked, never deleted: the history of which device sold what must stay.
grant select, insert, update on terminals, terminal_enrolment_codes to hola_app;

-- One-time challenges for terminal sign-in. Not tenant data (a random nonce per terminal id),
-- and written before the tenant is known, so it lives in the auth schema like the session table.
create table auth.terminal_challenge (
  id uuid primary key default gen_random_uuid(),
  terminal_id uuid not null references public.terminals(id),
  nonce text not null,
  expires_at timestamptz not null,
  used_at timestamptz
);
create index on auth.terminal_challenge (terminal_id);
grant select, insert, update, delete on auth.terminal_challenge to hola_app;

-- ---------------------------------------------------------------- pre-tenant lookups (condition a)
-- Redeems a single-use, unexpired enrolment code: activates the pending terminal with the
-- device's public key. Returns nothing if the code is unknown, used, expired or the terminal
-- is not pending; reveals nothing else.
create function app_redeem_enrolment(p_code_hash text, p_public_key jsonb)
returns table (terminal_id uuid, organization_id uuid, premises_id uuid)
language sql
volatile
security definer
set search_path = pg_catalog, public, auth
as $$
  with code as (
    update public.terminal_enrolment_codes c
    set used_at = now()
    where c.code_hash = p_code_hash and c.used_at is null and c.expires_at > now()
    returning c.terminal_id
  )
  update public.terminals t
  set public_key = p_public_key, status = 'active', enrolled_at = now()
  from code
  where t.id = code.terminal_id and t.status = 'pending'
  returning t.id, t.organization_id, t.premises_id
$$;

-- What terminal sign-in needs before the tenant is known: status and public key, nothing more.
create function app_terminal_auth(p_terminal_id uuid)
returns table (organization_id uuid, premises_id uuid, status text, public_key jsonb)
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select t.organization_id, t.premises_id, t.status, t.public_key
  from public.terminals t
  where t.id = p_terminal_id
$$;

revoke execute on function app_redeem_enrolment(text, jsonb) from public;
revoke execute on function app_terminal_auth(uuid) from public;
grant execute on function app_redeem_enrolment(text, jsonb) to hola_app;
grant execute on function app_terminal_auth(uuid) to hola_app;
