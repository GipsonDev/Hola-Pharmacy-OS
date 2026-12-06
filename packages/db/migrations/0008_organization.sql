-- 0008 — Organization structure (Phase 1 Step 1.4) and the audit hash chain
--
-- * Column-level grants: the API can never switch selling on or mark a licence verified (that is
--   the activation flow, Step 1.6), never changes a premises' category or code once created, and
--   never deletes structure (history must stay).
-- * A warehouse is never a selling premises: its stock locations are non-sellable.
-- * A premises, warehouse or stock location only points at a legal entity, premises or warehouse
--   of its own organization (foreign keys alone only check that the id exists).
-- * audit_events gets a per-organization chain position, so the hash chain has one order.

-- ---------------------------------------------------------------- grants
revoke insert, update, delete on legal_entities, premises, warehouses, stock_locations from hola_app;

grant insert (organization_id, legal_name, tin) on legal_entities to hola_app;
grant update (legal_name, tin) on legal_entities to hola_app;

-- licence_status and selling_enabled keep their defaults ('Evidence required', false).
grant insert (organization_id, legal_entity_id, code, name, category, licence_number, licence_expiry, pic_assignment, region)
  on premises to hola_app;
grant update (name, status, licence_number, licence_expiry, pic_assignment, region) on premises to hola_app;

-- authorization_status keeps its default; verifying it is the activation flow (Step 1.6).
grant insert (organization_id, legal_entity_id, name) on warehouses to hola_app;
grant update (name) on warehouses to hola_app;

grant insert (organization_id, premises_id, warehouse_id, name, kind, sellable) on stock_locations to hola_app;
grant update (name, sellable) on stock_locations to hola_app;

-- ---------------------------------------------------------------- rules in the database
alter table stock_locations add constraint stock_locations_warehouse_not_sellable
  check (warehouse_id is null or sellable = false);

create function organization_structure_same_tenant() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if tg_table_name in ('premises', 'warehouses') then
    if not exists (select 1 from public.legal_entities le
                   where le.id = new.legal_entity_id and le.organization_id = new.organization_id) then
      raise exception 'Legal entity belongs to another organization' using errcode = 'insufficient_privilege';
    end if;
  elsif tg_table_name = 'stock_locations' then
    if new.premises_id is not null and not exists (
         select 1 from public.premises p where p.id = new.premises_id and p.organization_id = new.organization_id) then
      raise exception 'Premises belongs to another organization' using errcode = 'insufficient_privilege';
    end if;
    if new.warehouse_id is not null and not exists (
         select 1 from public.warehouses w where w.id = new.warehouse_id and w.organization_id = new.organization_id) then
      raise exception 'Warehouse belongs to another organization' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;

create trigger premises_same_tenant before insert or update of legal_entity_id, organization_id on premises
  for each row execute function organization_structure_same_tenant();
create trigger warehouses_same_tenant before insert or update of legal_entity_id, organization_id on warehouses
  for each row execute function organization_structure_same_tenant();
create trigger stock_locations_same_tenant before insert or update of premises_id, warehouse_id, organization_id on stock_locations
  for each row execute function organization_structure_same_tenant();

-- ---------------------------------------------------------------- audit hash chain
-- audit_events is empty everywhere so far; each organization's chain has one gap-free order.
alter table audit_events add column chain_position bigint not null;
alter table audit_events add constraint audit_events_chain_unique unique (organization_id, chain_position);

create trigger audit_events_no_truncate
  before truncate on audit_events
  for each statement execute function forbid_mutation();
