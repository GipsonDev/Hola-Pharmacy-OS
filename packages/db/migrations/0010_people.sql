-- 0010 — Users and role assignments (Phase 1 Step 1.5, PR A)
--
-- * Column-level grants: the API creates users and edits their name, email, status and login link;
--   it gives roles and ends them (effective_to). Nothing is ever deleted, so history stays.
-- * Role history is not rewritten through the API. Offline sales are checked against who held which
--   role on the sale's business day (Step 1.3), so a role given "from last week" or ended "as of last
--   week" would change the outcome of days already traded. For writes made inside a tenant (every API
--   write; app_current_org() is set by withTenant) a role starts today or later, can end no earlier
--   than yesterday (= stops applying from today), and an already-ended role cannot be changed. The
--   database owner (migrations, data migration of history in Phase 6) is not limited.
-- * Business days are Africa/Dar_es_Salaam days, as in the sync actor rule; app_business_day() gives
--   today's.
-- * Premises-locked roles name a premises; Owner and System Administrator are organization-wide.
-- * A user and premises in an assignment belong to the assignment's organization.
-- * Once a user is linked to a login, the link is not moved or cleared from inside a tenant.

create function app_business_day() returns date
language sql stable
set search_path = pg_catalog
as $$ select (now() at time zone 'Africa/Dar_es_Salaam')::date $$;

alter table role_assignments alter column effective_from set default app_business_day();

-- ---------------------------------------------------------------- grants
revoke insert, update, delete on users, role_assignments from hola_app;

-- status keeps its default ('Active'); created_at is the server's time (0007 relies on it).
grant insert (organization_id, full_name, email) on users to hola_app;
grant update (full_name, email, status, auth_user_id) on users to hola_app;

grant insert (organization_id, user_id, role, premises_id, effective_from, effective_to) on role_assignments to hola_app;
grant update (effective_to) on role_assignments to hola_app;

-- ---------------------------------------------------------------- rules in the database
alter table role_assignments add constraint role_assignments_premises_by_role check (
  case when role in ('Owner', 'System Administrator') then premises_id is null else premises_id is not null end);

-- effective_to may be the day before effective_from: an assignment that never applies.
alter table role_assignments add constraint role_assignments_dates check (effective_to is null or effective_to >= effective_from - 1);

create function role_assignment_checks() returns trigger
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
      if new.effective_to is not null and new.effective_to < today - 1 then
        raise exception 'A role cannot end before today' using errcode = 'check_violation';
      end if;
    end if;
  end if;
  return new;
end $$;

create trigger role_assignments_checks before insert or update on role_assignments
  for each row execute function role_assignment_checks();

create function users_login_link_fixed() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if public.app_current_org() is not null and old.auth_user_id is not null
     and new.auth_user_id is distinct from old.auth_user_id then
    raise exception 'A user''s login link cannot be changed' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger users_login_link_fixed before update of auth_user_id on users
  for each row execute function users_login_link_fixed();
