import { adminQuery } from "../db";
import { enqueue, type EnqueueStats } from "./queue";
import { newsSource } from "./sources/news";
import { youtubeSource } from "./sources/youtube";
import type { Person, RawItem, Source } from "./types";

// Collection: YouTube and news sites -> label_queue. No AI here.
// Labelling happens in a Claude Code session (.claude/skills/label-queue).
// Runs from the Vercel cron route (/api/cron/daily) or the command line (npm run daily).

export type RunOptions = {
  /** Start of the window. Default: where the last complete run started, minus an hour. */
  since?: Date;
  /** Collect and print only; nothing queued. */
  dryRun?: boolean;
  sources?: Source[];
  /** Default: everyone tracked by a tenant with `collect` on. */
  people?: Person[];
  log?: (msg: string) => void;
};

export type RunResult = { since: string; complete: boolean; stats: EnqueueStats; errors: string[] };

const FIRST_RUN_LOOKBACK_MS = 2 * 24 * 3600 * 1000;
const OVERLAP_MS = 3600 * 1000;
const REFRESH_VIDEO_DAYS = 3;

async function defaultSince(): Promise<Date> {
  const rows = await adminQuery<{ started_at: Date }>(
    "select started_at from collection_run where complete order by started_at desc limit 1",
  );
  return rows[0] ? new Date(rows[0].started_at.getTime() - OVERLAP_MS) : new Date(Date.now() - FIRST_RUN_LOOKBACK_MS);
}

export async function runCollection(opts: RunOptions = {}): Promise<RunResult> {
  const log = opts.log ?? ((m: string) => console.log(`[collect] ${m}`));
  const errors: string[] = [];
  const warn = (m: string) => { errors.push(m); log(`warning: ${m}`); };
  let stats: EnqueueStats = {
    items_found: 0, items_queued: 0, items_already_stored: 0, comments_read: 0, comments_already_stored: 0, comments_queued: 0,
  };
  let complete = true;

  const people = opts.people ?? await adminQuery<Person>(
    `select distinct p.id, p.name_mn, p.name_en, p.aliases from person p
     join tracked_person tp on tp.person_id = p.id
     join tenant t on t.id = tp.tenant_id and t.collect
     order by p.name_en`,
  );
  const since = opts.since ?? (await defaultSince());
  log(`window from ${since.toISOString()}, ${people.length} tracked people`);
  if (!people.length) return { since: since.toISOString(), complete: true, stats, errors: ["no tracked people"] };

  const runId = opts.dryRun
    ? null
    : (await adminQuery<{ id: string }>("insert into collection_run (since) values ($1) returning id", [since]))[0].id;

  try {
    const youtubeChannels = await adminQuery<{ personId: string; channelId: string }>(
      `select person_id as "personId", external_id as "channelId" from channel
       where platform = 'youtube' and person_id = any($1)`,
      [people.map((p) => p.id)],
    );
    // Videos saved or waiting in the queue: read their new comments again.
    const recentVideoUrls = (
      await adminQuery<{ url: string }>(
        `select url from item where platform = 'youtube' and url is not null
           and published_at > now() - make_interval(days => $1)
         union
         select url from label_queue where item->>'platform' = 'youtube' and dropped_at is null
           and (item->>'publishedAt')::timestamptz > now() - make_interval(days => $1)`,
        [REFRESH_VIDEO_DAYS],
      )
    ).map((r) => r.url);

    const byUrl = new Map<string, RawItem>();
    for (const source of opts.sources ?? [newsSource, youtubeSource]) {
      try {
        const got = await source.collect({ people, since, youtubeChannels, recentVideoUrls, log, warn });
        if (got === null) {
          log(`${source.name}: skipped, not configured`);
          continue;
        }
        for (const it of got) {
          const prev = byUrl.get(it.url);
          if (prev) prev.matched = [...new Set([...prev.matched, ...it.matched])];
          else byUrl.set(it.url, it);
        }
      } catch (err) {
        complete = false;
        warn(`${source.name} failed: ${(err as Error).message}`);
      }
    }
    const raw = [...byUrl.values()];

    if (opts.dryRun) {
      stats.items_found = raw.length;
      for (const it of raw) {
        const names = it.matched.map((id) => people.find((p) => p.id === id)?.name_mn).join(", ");
        log(`  ${it.platform} ${it.publishedAt.slice(0, 16)} [${names}] ${it.title.slice(0, 90)} (${it.comments.length} comments)`);
      }
    } else {
      stats = await enqueue(raw);
    }
  } catch (err) {
    complete = false;
    warn(`run failed: ${(err as Error).message}`);
  }

  if (runId) {
    await adminQuery(
      "update collection_run set finished_at = now(), complete = $2, stats = $3, errors = $4 where id = $1",
      [runId, complete, JSON.stringify(stats), errors],
    );
  }
  log(`${complete ? "complete" : "INCOMPLETE"}: ${JSON.stringify(stats)}`);
  return { since: since.toISOString(), complete, stats, errors };
}
