-- 0006 — The API role only reads the user status history (fix to 0005)
--
-- 0002's default privileges give hola_app SELECT and INSERT on every new table in public.
-- 0005 granted SELECT on user_status_changes but did not take back the default INSERT, so the
-- API role could write history rows itself (for example a false "Active" before an offline
-- sale). The history is written only by the users trigger (record_user_status, as owner).
revoke insert, update, delete, truncate on user_status_changes from hola_app;
