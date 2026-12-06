-- 0014 — Premises activation and the Compliance Register (Phase 1 Step 1.6, AC-03)
--
-- Decided 6 Dec 2026:
-- * A premises licence is verified by a credential verifier (a Superintendent / PIC with a valid
--   Pharmacist credential), never by the premises' own named PIC. Who verifies is a rule in
--   packages/rules (canVerifyLicence), checked by the API; the database guarantees the shape.
-- * The named PIC is a user holding the Superintendent / PIC role at the premises. The premises gate
--   needs them to hold a valid credential at the premises: a Pharmacist for retail and wholesale; for
--   an ADDO, an ADDO Dispenser or higher (pending the superintendent pharmacist's confirmation).
-- * Selling is switched on by an Owner or the premises' General Manager, only when the licence is
--   verified and in date, the PIC is named and holds that credential. Either may switch it off.
-- * Compliance Register: obligations with a kind and a due date, completed once.
--
-- In the database, for writes made inside a tenant (the API):
-- * A licence becomes Verified only with evidence, a number, a future expiry and a verifier who is not
--   the named PIC; the verification time is the server's.
-- * Selling becomes enabled only when the premises is ready (same conditions as the gate) and names who
--   switched it; the time is the server's. A licence that is not Verified never leaves selling on.
-- * New licence evidence sends a Verified licence back to verification; a new named PIC switches
--   selling off (as 0009 does for the licence number, expiry and the PIC's name).
-- * The named PIC holds a current Superintendent / PIC role at the premises.
-- Existing rows are not re-checked: only changes are (local and demo data predate these rules).
--
-- 0009's premises_verified_licence_complete stays NOT VALID: development databases hold Verified
-- premises without a number or expiry (docs/backlog.md).

-- ---------------------------------------------------------------- documents: licence evidence
alter table documents drop constraint documents_kind_check;
alter table documents add constraint documents_kind_check check (kind in ('Credential evidence', 'Licence evidence'));

-- ---------------------------------------------------------------- premises
alter table premises
  add column pic_user_id uuid references users(id),
  add column licence_evidence_document_id uuid references documents(id),
  add column licence_verified_by uuid references users(id),
  add column licence_verified_at timestamptz,
  add column selling_changed_by uuid references users(id),
  add column selling_changed_at timestamptz;

create unique index premises_licence_evidence_unique on premises (licence_evidence_document_id)
  where licence_evidence_document_id is not null;

grant update (pic_user_id, licence_evidence_document_id, licence_status, licence_verified_by, selling_enabled, selling_changed_by)
  on premises to hola_app;

create function premises_required_designations(category premises_category) returns text[]
language sql immutable
set search_path = pg_catalog
as $$
  select case when category = 'ADDO'
    then array['Pharmacist', 'Pharmaceutical Technologist', 'Pharmaceutical Assistant', 'ADDO Dispenser']
    else array['Pharmacist'] end
$$;

create function premises_activation_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  today date := public.app_business_day();
  api boolean := public.app_current_org() is not null;
begin
  -- Same organization (foreign keys only check that the id exists).
  if new.pic_user_id is not null and not exists (
       select 1 from public.users u where u.id = new.pic_user_id and u.organization_id = new.organization_id) then
    raise exception 'User belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if new.licence_verified_by is not null and not exists (
       select 1 from public.users u where u.id = new.licence_verified_by and u.organization_id = new.organization_id) then
    raise exception 'Verifier belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if new.selling_changed_by is not null and not exists (
       select 1 from public.users u where u.id = new.selling_changed_by and u.organization_id = new.organization_id) then
    raise exception 'User belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if new.licence_evidence_document_id is not null and not exists (
       select 1 from public.documents d where d.id = new.licence_evidence_document_id
         and d.organization_id = new.organization_id and d.kind = 'Licence evidence') then
    raise exception 'Evidence belongs to another organization' using errcode = 'insufficient_privilege';
  end if;

  -- Changes that need sign-off again (a statement that sets the status itself keeps what it set).
  if new.licence_evidence_document_id is distinct from old.licence_evidence_document_id
     and old.licence_status = 'Verified' and new.licence_status = old.licence_status then
    new.licence_status := 'Pending verification';
  end if;
  if new.pic_user_id is distinct from old.pic_user_id and new.selling_enabled = old.selling_enabled then
    new.selling_enabled := false;
  end if;

  -- The named PIC holds the Superintendent / PIC role at this premises today.
  if api and new.pic_user_id is not null and new.pic_user_id is distinct from old.pic_user_id and not exists (
       select 1 from public.role_assignments ra
       where ra.user_id = new.pic_user_id and ra.role = 'Superintendent / PIC' and ra.premises_id = new.id
         and ra.effective_from <= today and (ra.effective_to is null or ra.effective_to >= today)) then
    raise exception 'The named PIC must hold the Superintendent / PIC role at this premises' using errcode = 'check_violation';
  end if;

  -- Licence verification.
  if new.licence_status = 'Verified' and old.licence_status <> 'Verified' then
    if api then
      if new.licence_verified_by is null or new.licence_evidence_document_id is null
         or new.licence_number is null or new.licence_expiry is null or new.licence_expiry <= today then
        raise exception 'A licence is verified with evidence, a number, a future expiry and a verifier' using errcode = 'check_violation';
      end if;
      if new.licence_verified_by is not distinct from new.pic_user_id then
        raise exception 'The named PIC cannot verify their own premises'' licence' using errcode = 'check_violation';
      end if;
    end if;
    new.licence_verified_at := clock_timestamp();
  elsif new.licence_status in ('Evidence required', 'Pending verification') then
    new.licence_verified_by := null;
    new.licence_verified_at := null;
  end if;

  -- A licence that is not Verified never leaves selling on.
  if new.licence_status <> 'Verified' then
    new.selling_enabled := false;
  end if;

  -- Switching selling on: only a ready premises, and it says who.
  if new.selling_enabled and not old.selling_enabled and api then
    if new.selling_changed_by is null or new.status <> 'Active' or new.licence_status <> 'Verified'
       or new.licence_expiry is null or new.licence_expiry <= today or new.pic_user_id is null
       or not exists (
         select 1 from public.professional_credentials pc
         where pc.user_id = new.pic_user_id and pc.premises_id = new.id and pc.status = 'Verified' and pc.expiry > today
           and pc.designation = any (public.premises_required_designations(new.category))) then
      raise exception 'Selling cannot be enabled: the premises is not ready' using errcode = 'check_violation';
    end if;
  end if;
  if new.selling_enabled is distinct from old.selling_enabled then
    new.selling_changed_at := clock_timestamp();
  end if;
  return new;
end $$;

-- Named to fire after premises_reverify_on_change (0009): triggers on one event fire in name order.
create trigger premises_z_activation_checks before update on premises
  for each row execute function premises_activation_checks();

-- ---------------------------------------------------------------- Compliance Register
create table compliance_obligations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  premises_id uuid not null references premises(id),
  kind text not null check (kind in ('Licence renewal', 'Inspection', 'Credential renewal', 'Other')),
  title text not null check (length(trim(title)) between 1 and 160),
  due_on date not null,
  status text not null default 'Open' check (status in ('Open', 'Done')),
  note text check (note is null or length(note) <= 500),
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  completed_by uuid references users(id),
  completed_at timestamptz,
  check ((status = 'Done') = (completed_by is not null and completed_at is not null))
);
create index on compliance_obligations (organization_id, premises_id, due_on);

alter table compliance_obligations enable row level security;
alter table compliance_obligations force row level security;
create policy tenant_isolation on compliance_obligations
  using (organization_id = app_current_org()) with check (organization_id = app_current_org());

revoke insert, update, delete on compliance_obligations from hola_app;
grant select on compliance_obligations to hola_app;
grant insert (organization_id, premises_id, kind, title, due_on, created_by) on compliance_obligations to hola_app;
grant update (status, completed_by, note) on compliance_obligations to hola_app;

create function compliance_obligation_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if not exists (select 1 from public.premises p where p.id = new.premises_id and p.organization_id = new.organization_id) then
    raise exception 'Premises belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.users u where u.id = new.created_by and u.organization_id = new.organization_id)
     or (new.completed_by is not null and not exists (
       select 1 from public.users u where u.id = new.completed_by and u.organization_id = new.organization_id)) then
    raise exception 'User belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'Done' then
      raise exception 'A completed obligation cannot be changed' using errcode = 'check_violation';
    end if;
    if new.status = 'Done' then
      new.completed_at := clock_timestamp();
    end if;
  elsif new.status <> 'Open' or new.completed_by is not null or new.completed_at is not null then
    raise exception 'A new obligation starts Open' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger compliance_obligations_checks before insert or update on compliance_obligations
  for each row execute function compliance_obligation_checks();
