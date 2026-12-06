-- 0009 — Licence and PIC changes need sign-off again; credentials are not the API's to verify
-- (Phase 1 Step 1.4, security review)
--
-- * Changing a premises' licence number or expiry after verification makes the licence
--   'Pending verification' again, and changing the licence or the pharmacist-in-charge switches
--   selling off. Otherwise an edited expiry (or a cleared one, read as "never expires") would keep a
--   verified licence counting at the counter and on sync replay. Enforced here, so it holds for
--   every path. A statement that sets licence_status or selling_enabled itself (the activation
--   flow, Step 1.6; the API has no grant on either) keeps the value it set.
-- * A verified licence always has a number and an expiry date. NOT VALID: checks new and changed
--   rows; rows from before this migration are left as they are.
-- * professional_credentials: the API may read them (the premises gate), never write them.
--   Verifying a credential is the activation flow (Step 1.6), which will grant what it needs.

create function premises_reverify_on_change() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  licence_changed boolean := new.licence_number is distinct from old.licence_number
                          or new.licence_expiry is distinct from old.licence_expiry;
  pic_changed boolean := new.pic_assignment is distinct from old.pic_assignment;
begin
  if licence_changed and old.licence_status = 'Verified' and new.licence_status = old.licence_status then
    new.licence_status := 'Pending verification';
  end if;
  if (licence_changed or pic_changed) and new.selling_enabled = old.selling_enabled then
    new.selling_enabled := false;
  end if;
  return new;
end $$;

revoke all on function premises_reverify_on_change() from public;

create trigger premises_reverify_on_change before update on premises
  for each row execute function premises_reverify_on_change();

alter table premises add constraint premises_verified_licence_complete
  check (licence_status <> 'Verified' or (licence_number is not null and licence_expiry is not null)) not valid;

revoke insert, update, delete on professional_credentials from hola_app;
