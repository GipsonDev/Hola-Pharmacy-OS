-- Step 1.6, compliance and security reviews:
-- * Switching selling on needs the named PIC still in post: an Active user holding the Superintendent / PIC
--   role at the premises today (0014 checked the role only when the PIC was named). The premises gate in
--   packages/rules checks the same at the counter and on sync replay, so ending the role or suspending the
--   user stops sales at once.
-- * Naming as PIC the person who verified the licence sends the licence back to verification: a licence is
--   never verified by the premises' own named PIC, whichever happened first.
-- * When the database switches selling off by itself (licence no longer verified, a new PIC), it no longer
--   names the person who last switched it: selling_changed_by is cleared.
create or replace function premises_activation_checks() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  today date := public.app_business_day();
  api boolean := public.app_current_org() is not null;
  -- What the statement itself asked for (before this trigger changes anything).
  was_on boolean := new.selling_enabled;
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
  if new.pic_user_id is distinct from old.pic_user_id and new.pic_user_id is not distinct from new.licence_verified_by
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

  -- Switching selling on: only a ready premises, and (API) it says who.
  if new.selling_enabled and not old.selling_enabled then
    if new.licence_status <> 'Verified' then
      raise exception 'Selling cannot be enabled: the premises is not ready' using errcode = 'check_violation';
    end if;
    if api and (new.selling_changed_by is null or new.status <> 'Active'
       or new.licence_expiry is null or new.licence_expiry <= today or new.pic_user_id is null
       -- the named PIC is still in post: Active, holding the PIC role here today
       or not exists (
         select 1 from public.users u
         where u.id = new.pic_user_id and u.status = 'Active' and exists (
           select 1 from public.role_assignments ra
           where ra.user_id = u.id and ra.role = 'Superintendent / PIC' and ra.premises_id = new.id
             and ra.effective_from <= today and (ra.effective_to is null or ra.effective_to >= today)))
       or not exists (
         select 1 from public.professional_credentials pc
         where pc.user_id = new.pic_user_id and pc.premises_id = new.id and pc.status = 'Verified' and pc.expiry > today
           and pc.designation = any (public.premises_required_designations(new.category)))) then
      raise exception 'Selling cannot be enabled: the premises is not ready' using errcode = 'check_violation';
    end if;
  end if;

  -- A licence that is not Verified never leaves selling on (a carried-over "on" is switched off).
  if new.licence_status <> 'Verified' then
    new.selling_enabled := false;
  end if;
  if new.selling_enabled is distinct from old.selling_enabled then
    new.selling_changed_at := clock_timestamp();
    -- Switched off by the database (not by the statement): nobody switched it.
    if old.selling_enabled and not new.selling_enabled and was_on then
      new.selling_changed_by := null;
    end if;
  end if;
  return new;
end $$;
