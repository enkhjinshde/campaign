-- Comments and the accounts behind them. All shared pool: public data, read-only to tenants.
--
-- Ordinary people are never stored by name. An account is a scrambled id
-- (key_hash); only public actors (outlets, pages, politicians, journalists)
-- may carry a name. The database enforces that below.

create extension if not exists pg_trgm;

create type comment_label as enum
  ('specific_criticism','general_criticism','specific_support','general_support','share','unclear');

create table account (
  id              uuid primary key default gen_random_uuid(),
  platform        platform not null,
  key_hash        text not null,                  -- sha256(platform + account id + secret salt)
  is_public       boolean not null default false,
  display_name    text,
  account_type    text,                           -- 'media outlet', 'page', 'politician', 'journalist' ...
  -- Public profile readings, when the platform shows them.
  joined_at       date,
  followers       int,
  following       int,
  total_posts     int,
  profile_locked  boolean,
  profile_read_at timestamptz,
  created_at      timestamptz not null default now(),
  unique (platform, key_hash),
  constraint no_names_for_private_accounts check (is_public or display_name is null)
);

alter table item add column account_id uuid references account(id) on delete set null;
-- Fingerprint of the normalised text, set only for text long enough to be distinctive.
alter table item add column text_hash text;
create index item_account on item (account_id);
create index item_text_hash on item (text_hash) where text_hash is not null;

-- Every comment that could be read. item.comments holds how many the platform
-- lists, so "read X of Y" is always visible.
create table comment (
  id             uuid primary key default gen_random_uuid(),
  item_id        uuid not null references item(id) on delete cascade,
  account_id     uuid not null references account(id) on delete cascade,
  key_hash       text unique,                     -- stops the same comment being stored twice
  text_original  text,
  published_at   timestamptz not null,
  likes          int,
  label          comment_label not null default 'unclear',
  text_hash      text
);
create index comment_item on comment (item_id);
create index comment_account on comment (account_id, published_at);
create index comment_text_hash on comment (text_hash) where text_hash is not null;

-- Tone of a comment toward each person it is about.
create table comment_mention (
  comment_id  uuid not null references comment(id) on delete cascade,
  person_id   uuid not null references person(id) on delete cascade,
  sentiment   sentiment not null,
  primary key (comment_id, person_id)
);
create index comment_mention_person on comment_mention (person_id);

create index story_title_trgm on story using gin (title_en gin_trgm_ops);

-- ───────────── Views used by the Accounts dashboard ─────────────

-- Everything an account wrote: its comments and its own posts.
create view account_act as
  select c.account_id, c.id as act_id, 'comment'::text as act_type, c.published_at, c.text_hash,
         i.story_id, i.platform
  from comment c join item i on i.id = c.item_id
  union all
  select i.account_id, i.id, 'post', i.published_at, i.text_hash, i.story_id, i.platform
  from item i where i.account_id is not null;

-- Tone of each account toward each person, over everything it wrote.
create view account_person_tone as
  select account_id, person_id,
         count(*) filter (where sentiment = 'positive')::int as positive,
         count(*) filter (where sentiment = 'neutral')::int  as neutral,
         count(*) filter (where sentiment = 'negative')::int as negative,
         count(*)::int as total
  from (
    select c.account_id, cm.person_id, cm.sentiment
    from comment_mention cm join comment c on c.id = cm.comment_id
    union all
    select i.account_id, m.person_id, m.sentiment
    from mention m join item i on i.id = m.item_id where i.account_id is not null
  ) t
  group by account_id, person_id;

-- A text used by three or more different accounts.
create view copied_text as
  select text_hash,
         count(distinct account_id)::int as accounts,
         count(*)::int as acts,
         min(published_at) as first_at,
         max(published_at) as last_at
  from account_act
  where text_hash is not null
  group by text_hash
  having count(distinct account_id) >= 3;

-- Warning signs per account. Each sign is common among ordinary people too;
-- several together on one account is what is worth a closer look.
create view account_signals as
with own_repeat as (
  select account_id from account_act where text_hash is not null
  group by account_id, text_hash having count(*) >= 3
),
copied as (
  select distinct a.account_id from account_act a join copied_text c on c.text_hash = a.text_hash
),
burst as (
  select distinct account_id from (
    select account_id,
           count(*) over (partition by account_id order by published_at
                          range between interval '10 minutes' preceding and current row) as in_window
    from account_act
  ) w where in_window >= 4
),
one_sided as (
  select distinct account_id from account_person_tone
  where total >= 5 and (negative = total or positive = total)
),
totals as (
  select account_id, count(*)::int as acts, count(distinct story_id)::int as stories
  from account_act group by account_id
)
select a.id as account_id,
       coalesce(t.acts, 0) as acts,
       coalesce(t.stories, 0) as stories,
       (a.id in (select account_id from own_repeat)) as repeats_own_text,
       (a.id in (select account_id from copied))     as shares_copied_text,
       (a.id in (select account_id from burst))      as posts_in_bursts,
       (a.id in (select account_id from one_sided))  as always_one_side,
       coalesce(a.joined_at > current_date - 365, false) as joined_recently,
       coalesce(a.total_posts::numeric / greatest(1, current_date - a.joined_at) > 50, false) as very_high_volume,
       coalesce(a.followers < 50, false) as very_few_followers
from account a left join totals t on t.account_id = a.id;

grant select on account, comment, comment_mention,
                account_act, account_person_tone, copied_text, account_signals to app_tenant;
