-- 0012 — Professional credentials with evidence (Phase 1 Step 1.5, PR B; AC-04)
--
-- Decided 6 Dec 2026:
-- * A credential is verified by a Superintendent / PIC who holds a valid Pharmacist credential, never
--   by its own holder; the Owner verifies only while the organization has no such verifier (the first
--   one). Who may verify is a rule in packages/rules (canVerifyCredential), checked by the API; the
--   database guarantees the shape: a Verified credential names its verifier, the time, and evidence,
--   and the verifier is not the holder.
-- * Evidence files are kept outside the database (a local folder in development, S3-compatible storage
--   at deployment). `documents` records what was stored: type, size, SHA-256 and where.
--
-- * documents: append-only for the API (insert and read; never changed or deleted).
-- * professional_credentials: the API may record a credential (always Pending verification), edit its
--   details, verify it and suspend it. 0009 made it read-only; this re-grants column by column.
--   Holder, premises and organization never change: a credential for another premises is a new record.
-- * Any change to the details of a Verified credential sends it back to Pending verification (in
--   every path, the database owner's included). A Suspended credential stays Suspended.
-- * verified_at is the server's time, set by the trigger when a credential becomes Verified.
-- * verified_on (0001) is superseded by verified_at and no longer written.

-- ---------------------------------------------------------------- documents
create table documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in ('Credential evidence')),
  content_type text not null check (content_type in ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes integer not null check (size_bytes between 1 and 10485760),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text not null unique,
  uploaded_by uuid not null references users(id),
  uploaded_at timestamptz not null default now(),
  -- A row can only point at its own organization's file.
  check (storage_key = organization_id::text || '/' || id::text)
);
create index on documents (organization_id, uploaded_by);

alter table documents enable row level security;
alter table documents force row level security;
create policy tenant_isolation on documents
  using (organization_id = app_current_org()) with check (organization_id = app_current_org());

-- Default privileges (0002) gave select, insert on every column: narrow insert to what the API sets.
revoke insert, update, delete on documents from hola_app;
grant select on documents to hola_app;
-- id too: the API makes it, because the storage key ("<organization>/<id>") is written before the row.
grant insert (id, organization_id, kind, content_type, size_bytes, sha256, storage_key, uploaded_by) on documents to hola_app;

create function document_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if not exists (select 1 from public.users u where u.id = new.uploaded_by and u.organization_id = new.organization_id) then
    raise exception 'User belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
create trigger documents_checks before insert on documents
  for each row execute function document_checks();

-- ---------------------------------------------------------------- credentials
alter table professional_credentials
  add column verified_by uuid references users(id),
  add column verified_at timestamptz,
  add column created_at timestamptz not null default now(),
  alter column status set default 'Pending verification';

alter table professional_credentials add constraint professional_credentials_evidence_fk
  foreign key (evidence_document_id) references documents(id);

-- One document is the evidence of one credential.
create unique index professional_credentials_evidence_unique on professional_credentials (evidence_document_id)
  where evidence_document_id is not null;

-- Designations (§3.3). Pending confirmation by the superintendent pharmacist.
alter table professional_credentials add constraint professional_credentials_designation check (
  designation in ('Pharmacist', 'Pharmaceutical Technologist', 'Pharmaceutical Assistant', 'ADDO Dispenser'));

alter table professional_credentials add constraint professional_credentials_text check (
  length(trim(registration_number)) between 1 and 60 and length(trim(issuing_authority)) between 1 and 120);

alter table professional_credentials add constraint professional_credentials_not_self_verified check (
  verified_by is null or verified_by <> user_id);

-- NOT VALID: demo rows created before this migration may be Verified without a verifier or evidence.
-- Every new or changed row is checked. Before real data: VALIDATE CONSTRAINT (docs/backlog.md).
alter table professional_credentials add constraint professional_credentials_verified_complete check (
  status <> 'Verified' or (verified_by is not null and verified_at is not null and evidence_document_id is not null)) not valid;

create function credential_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if not exists (select 1 from public.users u where u.id = new.user_id and u.organization_id = new.organization_id) then
    raise exception 'User belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.premises p where p.id = new.premises_id and p.organization_id = new.organization_id) then
    raise exception 'Premises belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if new.verified_by is not null and not exists (
       select 1 from public.users u where u.id = new.verified_by and u.organization_id = new.organization_id) then
    raise exception 'Verifier belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if new.evidence_document_id is not null and not exists (
       select 1 from public.documents d where d.id = new.evidence_document_id and d.organization_id = new.organization_id
         and d.kind = 'Credential evidence') then
    raise exception 'Evidence belongs to another organization' using errcode = 'insufficient_privilege';
  end if;

  if tg_op = 'UPDATE' then
    if new.user_id is distinct from old.user_id or new.premises_id is distinct from old.premises_id
       or new.organization_id is distinct from old.organization_id then
      raise exception 'A credential''s holder and premises cannot change' using errcode = 'check_violation';
    end if;
    -- Changed details need verification again.
    if old.status = 'Verified' and new.status = 'Verified' and (
         new.designation is distinct from old.designation
         or new.registration_number is distinct from old.registration_number
         or new.issuing_authority is distinct from old.issuing_authority
         or new.expiry is distinct from old.expiry
         or new.evidence_document_id is distinct from old.evidence_document_id) then
      new.status := 'Pending verification';
    end if;
    -- A suspension is not lifted by an edit or by verifying again: record a new credential.
    if old.status = 'Suspended' and new.status <> 'Suspended' and public.app_current_org() is not null then
      raise exception 'A suspended credential cannot be changed' using errcode = 'check_violation';
    end if;
  end if;

  if new.status = 'Verified' then
    if tg_op = 'INSERT' or old.status <> 'Verified' then
      -- Through the API, the verification time is the server's.
      if public.app_current_org() is not null or new.verified_at is null then
        new.verified_at := clock_timestamp();
      end if;
    end if;
  elsif new.status = 'Pending verification' then
    -- (A Suspended credential keeps who verified it.)
    new.verified_by := null;
    new.verified_at := null;
  end if;

  if tg_op = 'INSERT' and public.app_current_org() is not null and new.status <> 'Pending verification' then
    raise exception 'A new credential starts Pending verification' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger professional_credentials_checks before insert or update on professional_credentials
  for each row execute function credential_checks();

-- ---------------------------------------------------------------- grants (0009 revoked all writes)
-- status keeps its default on insert; verified_at is set by the trigger; created_at is the server's time.
grant insert (organization_id, user_id, premises_id, designation, registration_number, issuing_authority, expiry, evidence_document_id)
  on professional_credentials to hola_app;
grant update (designation, registration_number, issuing_authority, expiry, evidence_document_id, status, verified_by)
  on professional_credentials to hola_app;
-- Never deleted: a credential is suspended, or replaced by a new one.
