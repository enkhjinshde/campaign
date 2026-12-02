-- Stories: items that say the same thing are grouped under one title.
-- A story is part of the shared pool (it is a grouping of public items).
-- The private judgement about a story (risk, coordination) stays in `rumour`.

create type item_kind as enum ('news','blog','post','tweet','video');

create table story (
  id             uuid primary key default gen_random_uuid(),
  title_en       text not null,
  title_mn       text,
  -- true = an allegation or claim going around; false = ordinary news or activity
  is_rumour      boolean not null default false,
  status         verification not null default 'unverified',
  first_seen_at  timestamptz not null,
  created_at     timestamptz not null default now()
);
create index story_first_seen on story (first_seen_at desc);

alter table item add column kind item_kind not null default 'post';
alter table item add column story_id uuid references story(id) on delete set null;
create index item_story on item (story_id);

-- Links a tenant's private assessment to the shared story it is about.
alter table rumour add column story_id uuid references story(id) on delete set null;

grant select on story to app_tenant;
