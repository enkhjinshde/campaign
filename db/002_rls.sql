-- Tenant isolation, enforced by the database.
--
-- The app connects as the database owner, which can bypass row-level security.
-- So every tenant request runs inside a transaction that first does:
--     SET LOCAL ROLE app_tenant;
--     SELECT set_config('app.tenant_id', '<uuid>', true);
-- app_tenant cannot bypass RLS, cannot write the shared pool, and only sees
-- private rows whose tenant_id matches the setting. See src/lib/db.ts.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_tenant') then
    create role app_tenant nologin nobypassrls;
  end if;
end $$;

grant app_tenant to current_user;
grant usage on schema public to app_tenant;

-- Shared pool: read only.
grant select on person, channel, snapshot, item, mention to app_tenant;

-- Private tables: full access, filtered by policy.
grant select on tenant, membership to app_tenant;
grant select, insert, update, delete on tracked_person, rumour, advice_note, analysis_run to app_tenant;

create or replace function current_tenant() returns uuid
language sql stable as $$
  select nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

alter table tenant         enable row level security;
alter table membership     enable row level security;
alter table tracked_person enable row level security;
alter table rumour         enable row level security;
alter table advice_note    enable row level security;
alter table analysis_run   enable row level security;

create policy tenant_self on tenant
  for select to app_tenant using (id = current_tenant());

create policy membership_own on membership
  for select to app_tenant using (tenant_id = current_tenant());

create policy tracked_own on tracked_person
  for all to app_tenant
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

create policy rumour_own on rumour
  for all to app_tenant
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

create policy advice_own on advice_note
  for all to app_tenant
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

create policy run_own on analysis_run
  for all to app_tenant
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

-- Rule for rivals: the deep work (rumour register, advice) is stored only for
-- the tenant's own candidate, never for an opponent.
create or replace function enforce_subject_only() returns trigger
language plpgsql as $$
begin
  if not exists (
    select 1 from tracked_person tp
    where tp.tenant_id = new.tenant_id
      and tp.person_id = new.person_id
      and tp.role = 'subject'
  ) then
    raise exception 'deep analysis is stored only for the tenant''s own candidate'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger rumour_subject_only before insert or update on rumour
  for each row execute function enforce_subject_only();
create trigger advice_subject_only before insert or update on advice_note
  for each row execute function enforce_subject_only();
