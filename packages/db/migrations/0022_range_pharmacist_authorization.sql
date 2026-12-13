-- Phase 2 Step 2.3 PR C (V2.1 §17, AC-31): a prescription or controlled medicine in a premises' range needs
-- authorization by a Superintendent / PIC with a valid, verified Pharmacist credential before it can be sold there
-- (decided by the owner 8 Dec 2026, provisional until the superintendent pharmacist signs off). A non-pharmacist
-- Owner or General Manager may add it, but it waits. The sale check (packages/rules productEligibility) refuses an
-- unauthorized one; the range row records the current authorization, and premises_assortment_authorizations keeps
-- every authorization, withdrawal and clearing (the product taken out of the range) for good.
--
-- Provisional defaults (13 Dec 2026, reviews of PR C; the pharmacist's questions are in docs/backlog.md):
-- - Only the person making the change (its updated_by) authorizes or withdraws, holding the
--   Superintendent / PIC role in force AT THIS PREMISES, their own verified, unexpired Pharmacist credential
--   RECORDED AT THIS PREMISES, and not suspended (packages/rules canAuthorizeRangeMedicine).
-- - An authorization names the approved rule version it was given under. When another version comes into force
--   the sale check refuses until the pharmacist authorizes again under that version.
-- - Authorizing is always its own step: a new range row is never authorized as it is inserted (the trigger refuses
--   it and the app role has no insert grant on the columns), and the API never authorizes while putting it back.
-- - A pharmacist who may authorize there may withdraw an authorization; the product stays in the range, waiting.
--   Nobody else clears one on a row in the range. Taking the product out of the range clears it, and putting it
--   back needs a new one.

alter table premises_assortments
  add column authorized_by uuid references users(id),
  add column authorized_at timestamptz,
  add column authorization_credential_id uuid references professional_credentials(id),
  add column authorized_rule_version_id uuid references regulatory_rule_versions(id),
  add constraint premises_assortments_authorized check (
    (authorized_by is null and authorized_at is null and authorization_credential_id is null and authorized_rule_version_id is null)
    or (authorized_by is not null and authorized_at is not null and authorization_credential_id is not null
        and authorized_rule_version_id is not null and active));

-- Every authorization, and every end of one, kept for good: which credential and rule version stood behind the sales
-- made under it, and when it stopped. 'Withdrawn': a pharmacist withdrew it, the product staying in the range.
-- 'Cleared': it ended because the product was taken out of the range (by whoever made that change). Written only
-- by the trigger below; never changed or deleted.
create table premises_assortment_authorizations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  assortment_id uuid not null references premises_assortments(id),
  premises_id uuid not null references premises(id),
  product_id uuid not null references master_products(id),
  kind text not null check (kind in ('Authorized', 'Withdrawn', 'Cleared')),
  by_user_id uuid not null references users(id),
  credential_id uuid references professional_credentials(id),
  rule_version_id uuid references regulatory_rule_versions(id),
  occurred_at timestamptz not null,
  check ((kind = 'Authorized') = (credential_id is not null and rule_version_id is not null))
);
create index on premises_assortment_authorizations (organization_id, assortment_id, occurred_at);

alter table premises_assortment_authorizations enable row level security;
alter table premises_assortment_authorizations force row level security;
create policy tenant_isolation on premises_assortment_authorizations
  using (organization_id = app_current_org()) with check (organization_id = app_current_org());
create trigger premises_assortment_authorizations_no_change before update or delete on premises_assortment_authorizations
  for each row execute function forbid_mutation();
create trigger premises_assortment_authorizations_no_truncate before truncate on premises_assortment_authorizations
  for each statement execute function forbid_mutation();
revoke all on premises_assortment_authorizations from hola_app;
grant select on premises_assortment_authorizations to hola_app;

-- Whether `actor` may authorize, or withdraw an authorization, in this premises' range on `today`: active, the
-- Superintendent / PIC role there, and a valid Pharmacist credential recorded there.
create function range_authorizer_qualifies(actor uuid, org uuid, premises uuid, today date) returns boolean
language sql
stable
set search_path = pg_catalog, public
as $$
  select exists (select 1 from public.users u where u.id = actor and u.organization_id = org and u.status = 'Active')
     and exists (select 1 from public.role_assignments ra
                 where ra.user_id = actor and ra.organization_id = org and ra.role = 'Superintendent / PIC'
                   and ra.premises_id = premises and ra.effective_from <= today and (ra.effective_to is null or ra.effective_to >= today))
     and exists (select 1 from public.professional_credentials pc
                 where pc.user_id = actor and pc.organization_id = org and pc.premises_id = premises
                   and pc.designation = 'Pharmacist' and pc.status = 'Verified' and pc.expiry > today)
$$;

create function premises_assortment_authorization() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  actor uuid;
  today date := public.app_business_day();
  was_authorized boolean := tg_op = 'UPDATE' and old.authorized_by is not null;
begin
  -- Authorizing is its own step, never part of adding the product to the range (security review of PR C).
  if tg_op = 'INSERT' and (new.authorized_by is not null or new.authorization_credential_id is not null
                           or new.authorized_rule_version_id is not null) then
    raise exception 'A range entry is authorized as its own step, after it is added' using errcode = 'insufficient_privilege';
  end if;

  -- Out of the range: no authorization survives it (the history table keeps the past ones).
  if not new.active then
    new.authorized_by := null;
    new.authorized_at := null;
    new.authorization_credential_id := null;
    new.authorized_rule_version_id := null;
    return new;
  end if;

  if tg_op = 'UPDATE' and new.authorized_by is not distinct from old.authorized_by
     and new.authorization_credential_id is not distinct from old.authorization_credential_id
     and new.authorized_rule_version_id is not distinct from old.authorized_rule_version_id then
    new.authorized_at := old.authorized_at;
    return new;
  end if;

  actor := case when tg_op = 'INSERT' then new.created_by else new.updated_by end;

  if new.authorized_by is null then
    new.authorized_at := null;
    new.authorization_credential_id := null;
    new.authorized_rule_version_id := null;
    -- Withdrawing an authorization from a product that stays in the range: only a pharmacist who may authorize there.
    if was_authorized and not public.range_authorizer_qualifies(actor, new.organization_id, new.premises_id, today) then
      raise exception 'Only a Superintendent / PIC at this premises, with a valid Pharmacist credential recorded there, withdraws an authorization'
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;

  -- Authorizing, or authorizing again under another rule version.
  if was_authorized and new.authorized_rule_version_id is not distinct from old.authorized_rule_version_id then
    raise exception 'This range entry is already authorized under this rule version' using errcode = 'check_violation';
  end if;
  if new.authorized_by is distinct from actor then
    raise exception 'Only the person making the change authorizes it' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.users u where u.id = actor and u.organization_id = new.organization_id and u.status = 'Active') then
    raise exception 'A suspended or unknown person cannot authorize' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.role_assignments ra
                 where ra.user_id = actor and ra.organization_id = new.organization_id and ra.role = 'Superintendent / PIC'
                   and ra.premises_id = new.premises_id
                   and ra.effective_from <= today and (ra.effective_to is null or ra.effective_to >= today)) then
    raise exception 'Only a Superintendent / PIC at this premises authorizes a prescription or controlled medicine in its range' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.professional_credentials pc
                 where pc.id = new.authorization_credential_id and pc.user_id = actor and pc.organization_id = new.organization_id
                   and pc.premises_id = new.premises_id
                   and pc.designation = 'Pharmacist' and pc.status = 'Verified' and pc.expiry > today) then
    raise exception 'The authorization needs the authorizer''s own verified, unexpired Pharmacist credential recorded at this premises' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.regulatory_rule_versions rv
                 where rv.id = new.authorized_rule_version_id and rv.organization_id = new.organization_id
                   and rv.product_id = new.product_id and rv.status = 'Approved') then
    raise exception 'The authorization names an approved rule version of this product' using errcode = 'check_violation';
  end if;
  new.authorized_at := clock_timestamp();
  return new;
end $$;

-- Writes the history row after the change. SECURITY DEFINER: the app role cannot insert into the history itself.
create function premises_assortment_authorization_history() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if new.authorized_by is not null
     and (tg_op = 'INSERT' or new.authorized_by is distinct from old.authorized_by
          or new.authorized_rule_version_id is distinct from old.authorized_rule_version_id
          or new.authorization_credential_id is distinct from old.authorization_credential_id) then
    insert into public.premises_assortment_authorizations
      (organization_id, assortment_id, premises_id, product_id, kind, by_user_id, credential_id, rule_version_id, occurred_at)
    values (new.organization_id, new.id, new.premises_id, new.product_id, 'Authorized', new.authorized_by,
            new.authorization_credential_id, new.authorized_rule_version_id, new.authorized_at);
  elsif tg_op = 'UPDATE' and old.authorized_by is not null and new.authorized_by is null then
    -- Withdrawn by a pharmacist (still in the range), or cleared by taking the product out (security review of PR C).
    insert into public.premises_assortment_authorizations (organization_id, assortment_id, premises_id, product_id, kind, by_user_id, occurred_at)
    values (new.organization_id, new.id, new.premises_id, new.product_id,
            case when new.active then 'Withdrawn' else 'Cleared' end, new.updated_by, clock_timestamp());
  end if;
  return null;
end $$;

-- Postgres fires BEFORE ROW triggers of one event in name order. The order is explicit, not left to the names
-- happening to sort: the row checks (migration 0021: tenancy, immutable columns, revision, updated_by) first, then
-- the authorization. A database test (range-authorization.db.test.ts) fails if the order or the set changes.
alter trigger premises_assortments_checks on premises_assortments rename to premises_assortments_10_checks;
create trigger premises_assortments_20_pharmacist before insert or update on premises_assortments
  for each row execute function premises_assortment_authorization();
create trigger premises_assortments_history after insert or update on premises_assortments
  for each row execute function premises_assortment_authorization_history();

grant update (authorized_by, authorization_credential_id, authorized_rule_version_id) on premises_assortments to hola_app;
