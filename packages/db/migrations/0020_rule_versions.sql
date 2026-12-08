-- 0020 — Regulatory rule versions (Phase 2 Step 2.2; spec §3.2, §3.4, §6.2; AC-05, AC-06)
--
-- Decided 8 Dec 2026:
-- * The Owner or a pharmacist approver drafts a version and submits it for review (Draft → Pending review);
--   only a pharmacist approver (Superintendent / PIC with a valid Pharmacist credential) approves it, never
--   the Owner. Who may move a version is a rule in packages/rules (ruleVersionMoves), checked by the API; the
--   database guarantees the shape: allowed moves only, who submitted / approved / suspended, server times.
--   During the pilot the approver may be the person who submitted it (flagged on screen, ADR 0012).
-- * Only a Draft changes. An approved version is fixed; the Owner or a pharmacist suspends it, with a reason
--   (kept in the audit log). Suspended is final: a new version is approved instead. A suspended version in
--   force blocks sales; an older version never comes back by itself, not even after the suspended one's end
--   date (packages/rules ruleVersionInForce). A controlled medicine always needs a pharmacist (eligibility).
-- * A version under review or approved names its source authority and the day the source was checked (§3.4).
-- * A version takes effect today or later (Dar es Salaam business day) when it is approved: history is
--   never rewritten, and sales keep the version they used (AC-05). effective_to is the first day it no
--   longer applies.
-- * A demo product's versions carry its demo label and are never approved.
-- * Version numbers are given per product by the database. Rule versions are never deleted.

alter table regulatory_rule_versions
  alter column status set default 'Draft',
  add column source_authority text,
  add column source_checked_on date,
  add column demo boolean not null default false,
  add column revision integer not null default 1,
  add column created_by uuid references users(id),
  add column created_at timestamptz not null default now(),
  add column updated_at timestamptz not null default now(),
  add column submitted_by uuid references users(id),
  add column submitted_at timestamptz,
  add column approved_at timestamptz,
  add column suspended_by uuid references users(id),
  add column suspended_at timestamptz;

alter table regulatory_rule_versions add constraint regulatory_rule_versions_shape check (
  cardinality(permitted_categories) >= 1
  and array_position(permitted_categories, null) is null
  and length(trim(source_reference)) between 1 and 200
  and (source_authority is null or length(trim(source_authority)) between 1 and 120)
  and (effective_to is null or effective_to > effective_from));
alter table regulatory_rule_versions add constraint regulatory_rule_versions_complete check (
  (status not in ('Pending review') or (submitted_by is not null and submitted_at is not null))
  and (status not in ('Approved', 'Suspended') or (approved_by is not null and approved_at is not null))
  and (status <> 'Suspended' or (suspended_by is not null and suspended_at is not null)));

create index on regulatory_rule_versions (organization_id, product_id);

create function regulatory_rule_version_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  product public.master_products%rowtype;
  api boolean := public.app_current_org() is not null;
  content_changed boolean;
begin
  if tg_op = 'INSERT' then
    -- Lock the product: version numbers are given one at a time.
    select * into product from public.master_products where id = new.product_id for update;
    if not found or product.organization_id <> new.organization_id then
      raise exception 'Product belongs to another organization' using errcode = 'insufficient_privilege';
    end if;
    if product.lifecycle = 'Withdrawn' then
      raise exception 'A withdrawn product gets no new rule version' using errcode = 'check_violation';
    end if;
    if new.created_by is not null and not exists (
         select 1 from public.users u where u.id = new.created_by and u.organization_id = new.organization_id) then
      raise exception 'Creator belongs to another organization' using errcode = 'insufficient_privilege';
    end if;
    if api and (new.status <> 'Draft' or new.created_by is null) then
      raise exception 'A new rule version starts as Draft and names its creator' using errcode = 'check_violation';
    end if;
    if (select count(distinct c) from unnest(new.permitted_categories) c) <> cardinality(new.permitted_categories) then
      raise exception 'A premises type is listed twice' using errcode = 'check_violation';
    end if;
    new.version := coalesce((select max(version) from public.regulatory_rule_versions where product_id = new.product_id), 0) + 1;
    new.demo := product.demo;
    new.revision := 1;
    new.created_at := clock_timestamp();
    new.updated_at := new.created_at;
    return new;
  end if;

  if new.organization_id is distinct from old.organization_id or new.product_id is distinct from old.product_id
     or new.version is distinct from old.version or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at or new.demo is distinct from old.demo then
    raise exception 'A rule version''s product, number, creator and demo label cannot change' using errcode = 'check_violation';
  end if;
  if old.status = 'Suspended' then
    raise exception 'A suspended rule version cannot change' using errcode = 'check_violation';
  end if;

  content_changed := new.permitted_categories is distinct from old.permitted_categories
    or new.prescription_required is distinct from old.prescription_required or new.controlled is distinct from old.controlled
    or new.source_reference is distinct from old.source_reference or new.source_authority is distinct from old.source_authority
    or new.source_checked_on is distinct from old.source_checked_on or new.effective_from is distinct from old.effective_from
    or new.effective_to is distinct from old.effective_to;
  if content_changed and old.status <> 'Draft' then
    raise exception 'Only a draft rule version changes' using errcode = 'check_violation';
  end if;
  if content_changed and (select count(distinct c) from unnest(new.permitted_categories) c) <> cardinality(new.permitted_categories) then
    raise exception 'A premises type is listed twice' using errcode = 'check_violation';
  end if;

  if new.status is distinct from old.status and (old.status, new.status) not in (
       ('Draft', 'Pending review'), ('Pending review', 'Draft'), ('Pending review', 'Approved'), ('Approved', 'Suspended')) then
    raise exception 'A rule version cannot move from % to %', old.status, new.status using errcode = 'check_violation';
  end if;

  -- Who did what is set by the move, and only by the move; times are the server's.
  -- The source register (§3.4): a version under review or approved names its issuing authority and the
  -- day the source was last checked (compliance review of Step 2.2).
  if new.status in ('Pending review', 'Approved') and new.status is distinct from old.status
     and (new.source_authority is null or new.source_checked_on is null) then
    raise exception 'A rule version for review names its source authority and the day the source was checked' using errcode = 'check_violation';
  end if;
  if new.status = 'Pending review' and old.status = 'Draft' then
    if new.submitted_by is null then raise exception 'A submission names who submitted' using errcode = 'check_violation'; end if;
    new.submitted_at := clock_timestamp();
  elsif new.status = 'Draft' then
    new.submitted_by := null;
    new.submitted_at := null;
  else
    new.submitted_by := old.submitted_by;
    new.submitted_at := old.submitted_at;
  end if;
  if new.status = 'Approved' and old.status = 'Pending review' then
    if new.approved_by is null then raise exception 'An approval names its approver' using errcode = 'check_violation'; end if;
    if new.demo then raise exception 'A demo product''s rule version is never approved' using errcode = 'check_violation'; end if;
    if new.effective_from < public.app_business_day() then
      raise exception 'A rule version takes effect today or later' using errcode = 'check_violation';
    end if;
    new.approved_at := clock_timestamp();
  else
    new.approved_by := old.approved_by;
    new.approved_at := old.approved_at;
  end if;
  if new.status = 'Suspended' and old.status = 'Approved' then
    if new.suspended_by is null then raise exception 'A suspension names who suspended' using errcode = 'check_violation'; end if;
    new.suspended_at := clock_timestamp();
  else
    new.suspended_by := old.suspended_by;
    new.suspended_at := old.suspended_at;
  end if;
  if (new.submitted_by is not null and new.submitted_by is distinct from old.submitted_by
        and not exists (select 1 from public.users u where u.id = new.submitted_by and u.organization_id = new.organization_id))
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

create trigger regulatory_rule_versions_checks before insert or update on regulatory_rule_versions
  for each row execute function regulatory_rule_version_checks();

-- Default privileges (0002) gave the API select and insert on every column, and 0002 granted update and
-- delete outright: narrow both to what the API sets. version, demo, status (Draft) and times are the
-- database's on insert.
revoke insert, update, delete on regulatory_rule_versions from hola_app;
grant insert (organization_id, product_id, permitted_categories, prescription_required, controlled, source_reference,
              source_authority, source_checked_on, effective_from, effective_to, created_by)
  on regulatory_rule_versions to hola_app;
grant update (permitted_categories, prescription_required, controlled, source_reference, source_authority, source_checked_on,
              effective_from, effective_to, status, submitted_by, approved_by, suspended_by)
  on regulatory_rule_versions to hola_app;
