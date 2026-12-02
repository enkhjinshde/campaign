-- Two layers of data:
--   SHARED POOL - public facts, collected once, readable by every tenant.
--   PRIVATE     - analysis and strategy; every row carries tenant_id and is
--                 protected by row-level security (002_rls.sql).

create extension if not exists pgcrypto;

-- ───────────── SHARED POOL ─────────────

create type platform as enum ('facebook','x','youtube','tiktok','news','threads','instagram');
create type sentiment as enum ('positive','neutral','negative');

-- A politician or public figure that can be tracked.
create table person (
  id             uuid primary key default gen_random_uuid(),
  name_mn        text not null,
  name_en        text not null,
  aliases        text[] not null default '{}',   -- spelling variants for search
  party          text,
  office         text,
  constituency   text,
  parliament_id  int,                             -- id on the parliament open API
  created_at     timestamptz not null default now()
);

-- An official page or account of a person, used for follower snapshots.
create table channel (
  id           uuid primary key default gen_random_uuid(),
  person_id    uuid not null references person(id) on delete cascade,
  platform     platform not null,
  external_id  text not null,                     -- page id, channel id or handle
  url          text,
  created_at   timestamptz not null default now(),
  unique (platform, external_id)
);

-- One reading of a channel's public counts. Twice a day gives the AM/PM chart.
create table snapshot (
  id             uuid primary key default gen_random_uuid(),
  channel_id     uuid not null references channel(id) on delete cascade,
  taken_at       timestamptz not null default now(),
  followers      int,
  talking_about  int,                             -- Facebook "people talking about this"
  secondary      int                              -- platform-dependent second count
);
create index snapshot_channel_time on snapshot (channel_id, taken_at desc);

-- One public post, article, video or comment group.
-- Private commenters are never stored by name: author_label is an outlet,
-- a page, a public account, or a group label such as "Reel commenters".
create table item (
  id             uuid primary key default gen_random_uuid(),
  platform       platform not null,
  url            text unique,
  author_label   text not null,
  author_type    text,
  text_original  text,
  summary_en     text,
  language       text,
  published_at   timestamptz not null,
  reactions      int,
  comments       int,
  shares         int,
  views          int,
  collected_at   timestamptz not null default now()
);
create index item_published on item (published_at desc);

-- An item mentioning a person, with tone toward THAT person.
-- One item naming three people has three rows.
create table mention (
  id         uuid primary key default gen_random_uuid(),
  item_id    uuid not null references item(id) on delete cascade,
  person_id  uuid not null references person(id) on delete cascade,
  sentiment  sentiment not null,
  topic      text,
  unique (item_id, person_id)
);
create index mention_person on mention (person_id);

-- ───────────── PRIVATE (tenant) ─────────────

create type member_role as enum ('owner','analyst','viewer');
create type track_role as enum ('subject','opponent');
create type verification as enum ('unverified','confirmed_true','confirmed_false','misleading');
create type level as enum ('low','medium','high');

-- One campaign.
create table tenant (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique,
  name        text not null,
  created_at  timestamptz not null default now()
);

create table membership (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references tenant(id) on delete cascade,
  user_id    text not null,                       -- Supabase auth user id
  email      text not null,
  role       member_role not null default 'viewer',
  unique (tenant_id, user_id)
);
create index membership_user on membership (user_id);

-- subject  = the tenant's own candidate: gets the full report.
-- opponent = a rival: public comparison only.
create table tracked_person (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references tenant(id) on delete cascade,
  person_id  uuid not null references person(id) on delete cascade,
  role       track_role not null,
  unique (tenant_id, person_id)
);

-- The rumour register. A claim stays "unverified" until a record says otherwise.
create table rumour (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenant(id) on delete cascade,
  person_id       uuid not null references person(id) on delete cascade,
  claim           text not null,
  first_seen_at   timestamptz,
  first_seen_url  text,
  status          verification not null default 'unverified',
  risk            level not null default 'low',
  coordination    level not null default 'low',   -- a rating, not a finding about who is behind it
  evidence        text,
  updated_at      timestamptz not null default now()
);
create index rumour_tenant_person on rumour (tenant_id, person_id);

-- Advice and analysis text for the tenant's own candidate.
create table advice_note (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  person_id   uuid not null references person(id) on delete cascade,
  title       text not null,
  body        text not null,
  measure     text,
  created_at  timestamptz not null default now()
);
create index advice_tenant_person on advice_note (tenant_id, person_id);

-- Log of each scheduled analysis run for a tenant.
create table analysis_run (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references tenant(id) on delete cascade,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  summary      text,
  items_read   int not null default 0
);
create index run_tenant_time on analysis_run (tenant_id, started_at desc);
