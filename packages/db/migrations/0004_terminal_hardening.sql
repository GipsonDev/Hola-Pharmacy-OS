-- 0004 — Terminal lifecycle hardening (security review of Step 1.2 PR C)
--
-- 0003 let the API role insert and update any column of terminals and enrolment codes, so a
-- bug or a future route could re-activate a revoked terminal, swap its key, insert an already
-- active terminal or make a used code work again. Revocation (ADR 0004 condition b) must hold
-- in the database, not only in the service.

-- ---------------------------------------------------------------- narrower grants
revoke insert, update on terminals from hola_app;
grant insert (organization_id, premises_id, register_code, label, created_by) on terminals to hola_app;
grant update (status, revoked_at, revoked_by, revoked_reason) on terminals to hola_app;
-- Codes are created by the API and spent only by app_redeem_enrolment() (runs as owner).
revoke update on terminal_enrolment_codes from hola_app;

-- ---------------------------------------------------------------- lifecycle, for every role
-- New terminals start pending, with no key, at a premises of their own organization.
-- Allowed changes: pending -> active (enrolment, with a key), pending -> revoked, active -> revoked.
-- Revoked is final; the key, organization, premises and register never change once set.
create function terminal_lifecycle() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'pending' or new.public_key is not null or new.enrolled_at is not null
       or new.revoked_at is not null or new.revoked_by is not null then
      raise exception 'A new terminal must be pending, with no key, until it is enrolled' using errcode = 'check_violation';
    end if;
    if not exists (select 1 from public.premises p where p.id = new.premises_id and p.organization_id = new.organization_id) then
      raise exception 'Terminal premises belongs to another organization' using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;

  if new.organization_id is distinct from old.organization_id or new.premises_id is distinct from old.premises_id
     or new.register_code is distinct from old.register_code or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'A terminal''s organization, premises, register and creator never change' using errcode = 'check_violation';
  end if;
  if old.public_key is not null and new.public_key is distinct from old.public_key then
    raise exception 'A terminal''s key never changes once enrolled; revoke it and enrol a new terminal' using errcode = 'check_violation';
  end if;
  if old.status = 'revoked' and (new.status <> 'revoked' or new.revoked_at is distinct from old.revoked_at
     or new.revoked_by is distinct from old.revoked_by or new.revoked_reason is distinct from old.revoked_reason) then
    raise exception 'A revoked terminal stays revoked' using errcode = 'check_violation';
  end if;
  if old.status = 'active' and new.status = 'pending' then
    raise exception 'An enrolled terminal cannot go back to pending' using errcode = 'check_violation';
  end if;
  if old.status = 'pending' and new.status = 'active' and (new.public_key is null or new.enrolled_at is null) then
    raise exception 'A terminal becomes active only by enrolment, with a key' using errcode = 'check_violation';
  end if;
  if new.status <> 'revoked' and (new.revoked_at is not null or new.revoked_by is not null or new.revoked_reason is not null) then
    raise exception 'Revocation fields are set only when revoking' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger terminals_lifecycle
  before insert or update on terminals
  for each row execute function terminal_lifecycle();

-- Spent codes never come back, for every role.
create function enrolment_code_single_use() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if old.used_at is not null then
    raise exception 'An enrolment code is used once' using errcode = 'check_violation';
  end if;
  if new.code_hash is distinct from old.code_hash or new.terminal_id is distinct from old.terminal_id
     or new.organization_id is distinct from old.organization_id or new.expires_at > old.expires_at then
    raise exception 'An enrolment code never changes or lives longer; only its use (or an earlier expiry) is recorded'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger terminal_enrolment_codes_single_use
  before update on terminal_enrolment_codes
  for each row execute function enrolment_code_single_use();
