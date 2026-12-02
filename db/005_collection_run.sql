-- Log of each daily collection run (YouTube, news sites). Shared, not per tenant:
-- collection fills the shared pool once for everyone. Tenants cannot read it
-- (no grant to app_tenant); it is for the operator.
--
-- The next run starts from the `since` of the last run that finished completely,
-- so a run that was cut short is picked up again instead of leaving a gap.

create table collection_run (
  id           uuid primary key default gen_random_uuid(),
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  since        timestamptz not null,
  complete     boolean not null default false,   -- every source read and everything labelled
  stats        jsonb not null default '{}',
  errors       text[] not null default '{}'
);
create index collection_run_time on collection_run (started_at desc);
