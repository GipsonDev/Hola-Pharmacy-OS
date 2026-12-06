-- 0011 — Security review of Step 1.5 PR A (decided 6 Dec 2026)
--
-- * A login created by someone else (an Owner or GM through the people API) must have its
--   password changed by its holder before it can do anything else: whoever created it knows the
--   password. The caller hook refuses business routes while password_change_required is set; a
--   successful password change clears it.
-- * Ending a role: the last day is today at the earliest (was yesterday). Offline sales are checked
--   by business day, so a role ended "from today" would send that day's earlier sales to review.
--   To cut someone off at once, suspend them: suspensions are timestamped and do not reach back.
-- * A user can only be linked (inside a tenant) to a login of their own organization: the login's
--   username starts with the organization's login code.

alter table auth."user" add column password_change_required boolean not null default false;

create or replace function role_assignment_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  today date := public.app_business_day();
begin
  if not exists (select 1 from public.users u where u.id = new.user_id and u.organization_id = new.organization_id) then
    raise exception 'User belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if new.premises_id is not null and not exists (
       select 1 from public.premises p where p.id = new.premises_id and p.organization_id = new.organization_id) then
    raise exception 'Premises belongs to another organization' using errcode = 'insufficient_privilege';
  end if;
  if public.app_current_org() is not null then
    if tg_op = 'INSERT' and new.effective_from < today then
      raise exception 'A role cannot start before today' using errcode = 'check_violation';
    end if;
    if tg_op = 'UPDATE' then
      if old.effective_to is not null and old.effective_to < today then
        raise exception 'An ended role cannot be changed' using errcode = 'check_violation';
      end if;
      if new.effective_to is not null and new.effective_to < today then
        raise exception 'A role cannot end before today' using errcode = 'check_violation';
      end if;
    end if;
  end if;
  return new;
end $$;

create or replace function users_login_link_fixed() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if public.app_current_org() is not null and new.auth_user_id is distinct from old.auth_user_id then
    if old.auth_user_id is not null then
      raise exception 'A user''s login link cannot be changed' using errcode = 'insufficient_privilege';
    end if;
    if not exists (
         select 1 from auth."user" a join public.organizations o on o.id = new.organization_id
         where a.id = new.auth_user_id and o.login_code is not null
           and left(a.username, length(o.login_code) + 1) = lower(o.login_code) || '.') then
      raise exception 'Login belongs to another organization' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;
