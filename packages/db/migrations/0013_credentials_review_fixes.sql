-- 0013 — Compliance review of Step 1.5 PR B
--
-- * A Suspended credential cannot be changed at all through the API (0012 refused lifting the
--   suspension but still let its details be edited). The database owner is not limited.

create function credential_suspension_final() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if public.app_current_org() is not null and old.status = 'Suspended' and (
       new.designation is distinct from old.designation
       or new.registration_number is distinct from old.registration_number
       or new.issuing_authority is distinct from old.issuing_authority
       or new.expiry is distinct from old.expiry
       or new.evidence_document_id is distinct from old.evidence_document_id
       or new.status is distinct from old.status
       or new.verified_by is distinct from old.verified_by) then
    raise exception 'A suspended credential cannot be changed' using errcode = 'check_violation';
  end if;
  return new;
end $$;

-- Named to sort before professional_credentials_checks: triggers on one event fire in name order.
create trigger professional_credentials_a_suspension_final before update on professional_credentials
  for each row execute function credential_suspension_final();
