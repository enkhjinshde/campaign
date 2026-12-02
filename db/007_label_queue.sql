-- Collected items waiting to be labelled. Collection (cron) fills it; a Claude Code
-- session drains it (`/label-queue` skill, scripts/queue.ts) and saves through ingest().
--
-- Account ids are scrambled before an item enters the queue, so raw platform ids
-- never reach the database. Names are kept only for public publishers.
-- Operator-only: no grant to app_tenant.

create table label_queue (
  id          uuid primary key default gen_random_uuid(),
  url         text not null unique,
  item        jsonb not null,            -- QueuedItem; `comments` holds only unlabelled ones
  stored      boolean not null default false, -- item already saved; only its comments need labels
  queued_at   timestamptz not null default now(),
  claimed_at  timestamptz,               -- handed to a labeller; free again after 2 hours
  claim_id    text,
  attempts    int not null default 0,
  -- Judged not about anyone tracked. Kept (without comments) so the same item is not
  -- queued and labelled again while it is still in a feed or search result.
  dropped_at  timestamptz
);
create index label_queue_order on label_queue (queued_at);
