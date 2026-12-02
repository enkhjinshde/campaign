import { adminQuery } from "../db";
import { accountKey, commentKey } from "../fingerprint";
import { ingest, type IngestItem, type IngestResult } from "../ingest";
import { aiConfigured, COMMENT_BATCH, defaultModels, labelComments, labelItem, type Models, type RecentStory } from "./label";
import { newsSource } from "./sources/news";
import { youtubeSource } from "./sources/youtube";
import type { Person, RawItem, Source } from "./types";

// The daily run: collect from YouTube and news sites -> drop what is already
// stored -> label tone, comment labels and stories -> save through ingest().
// Runs from the Vercel cron route (/api/cron/daily) or the command line (npm run daily).

export type RunOptions = {
  /** Start of the window. Default: where the last complete run started, minus an hour. */
  since?: Date;
  /** Collect and report only: no labelling, nothing saved. */
  dryRun?: boolean;
  sources?: Source[];
  models?: Models;
  /** Default: everyone tracked by a tenant with `collect` on. */
  people?: Person[];
  /** Epoch ms after which no new labelling starts; what is left is picked up next run. */
  deadline?: number;
  log?: (msg: string) => void;
};

export type RunStats = {
  items_found: number;
  items_already_stored: number;
  items_labelled: number;
  items_not_about_anyone: number;
  comments_read: number;
  comments_already_stored: number;
  comments_labelled: number;
} & IngestResult;

export type RunResult = { since: string; complete: boolean; stats: RunStats; errors: string[] };

const FIRST_RUN_LOOKBACK_MS = 2 * 24 * 3600 * 1000;
const OVERLAP_MS = 3600 * 1000;
const REFRESH_VIDEO_DAYS = 3;
const CONCURRENCY = Number(process.env.LABEL_CONCURRENCY ?? 4);
const INGEST_CHUNK = 25;

async function mapLimit<T, R>(list: T[], limit: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

async function defaultSince(): Promise<Date> {
  const rows = await adminQuery<{ started_at: Date }>(
    "select started_at from collection_run where complete order by started_at desc limit 1",
  );
  return rows[0] ? new Date(rows[0].started_at.getTime() - OVERLAP_MS) : new Date(Date.now() - FIRST_RUN_LOOKBACK_MS);
}

export async function runDaily(opts: RunOptions = {}): Promise<RunResult> {
  const log = opts.log ?? ((m: string) => console.log(`[daily] ${m}`));
  const errors: string[] = [];
  const warn = (m: string) => { errors.push(m); log(`warning: ${m}`); };
  const stats: RunStats = {
    items_found: 0, items_already_stored: 0, items_labelled: 0, items_not_about_anyone: 0,
    comments_read: 0, comments_already_stored: 0, comments_labelled: 0,
    items: 0, comments_new: 0, comments_seen_before: 0, stories_created: 0, grouped_by_title: 0, grouped_by_text: 0, ungrouped: 0,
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

  const finish = async (): Promise<RunResult> => {
    if (runId) {
      await adminQuery(
        "update collection_run set finished_at = now(), complete = $2, stats = $3, errors = $4 where id = $1",
        [runId, complete, JSON.stringify(stats), errors],
      );
    }
    log(`${complete ? "complete" : "INCOMPLETE"}: ${JSON.stringify(stats)}`);
    return { since: since.toISOString(), complete, stats, errors };
  };

  try {
    // ── 1. Collect ──
    const ids = people.map((p) => p.id);
    const youtubeChannels = await adminQuery<{ personId: string; channelId: string }>(
      `select person_id as "personId", external_id as "channelId" from channel
       where platform = 'youtube' and person_id = any($1)`,
      [ids],
    );
    const recentVideoUrls = (
      await adminQuery<{ url: string }>(
        `select url from item where platform = 'youtube' and url is not null
         and published_at > now() - make_interval(days => $1)`,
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
    stats.items_found = raw.length;

    // ── 2. Drop what is already stored ──
    const stored = new Map(
      (
        await adminQuery<{ url: string; story_id: string | null; mentions: { person_id: string; sentiment: "positive" | "neutral" | "negative"; topic: string | null }[] }>(
          `select i.url, i.story_id,
                  coalesce(json_agg(json_build_object('person_id', m.person_id, 'sentiment', m.sentiment, 'topic', m.topic))
                           filter (where m.person_id is not null), '[]') as mentions
           from item i left join mention m on m.item_id = i.id
           where i.url = any($1) group by i.url, i.story_id`,
          [raw.map((r) => r.url)],
        )
      ).map((r) => [r.url, r]),
    );
    stats.items_already_stored = raw.filter((r) => stored.has(r.url)).length;

    const keyOf = (it: RawItem, c: RawItem["comments"][number]) =>
      commentKey(it.url, accountKey(it.platform, c.authorId), c.publishedAt, c.text);
    const allKeys = raw.flatMap((it) => it.comments.map((c) => keyOf(it, c)));
    const knownKeys = new Set(
      (await adminQuery<{ key_hash: string }>("select key_hash from comment where key_hash = any($1)", [allKeys])).map((r) => r.key_hash),
    );
    stats.comments_read = allKeys.length;
    for (const it of raw) it.comments = it.comments.filter((c) => !knownKeys.has(keyOf(it, c)));
    stats.comments_already_stored = stats.comments_read - raw.reduce((n, it) => n + it.comments.length, 0);

    // Stored items with no new comments need no work.
    const work = raw.filter((it) => !stored.has(it.url) || it.comments.length > 0);

    if (opts.dryRun) {
      for (const it of work) {
        const names = it.matched.map((id) => people.find((p) => p.id === id)?.name_mn).join(", ");
        log(`  ${stored.has(it.url) ? "old" : "NEW"} ${it.platform} ${it.publishedAt.slice(0, 16)} [${names}] ${it.title.slice(0, 90)} (${it.comments.length} new comments)`);
      }
      return await finish();
    }

    if (!opts.models && !aiConfigured()) {
      complete = false;
      warn("AI_GATEWAY_API_KEY is not set: nothing was labelled or saved");
      return await finish();
    }
    const models = opts.models ?? defaultModels();

    // ── 3. Label ──
    const stories = await adminQuery<RecentStory>(
      `select id, title_en, is_rumour from story where first_seen_at > now() - interval '30 days'
       order by first_seen_at desc limit 200`,
    );
    const timeLeft = () => !opts.deadline || Date.now() < opts.deadline;

    const ready = await mapLimit(work, CONCURRENCY, async (it): Promise<IngestItem | null> => {
      if (!timeLeft()) { complete = false; return null; }
      try {
        const old = stored.get(it.url);
        let mentions: IngestItem["mentions"];
        let base: Pick<IngestItem, "kind" | "summary_en" | "language" | "story">;
        if (old) {
          mentions = old.mentions.map((m) => ({ ...m, topic: m.topic ?? undefined }));
          base = { kind: it.kind, story: old.story_id ? { id: old.story_id } : undefined };
        } else {
          const label = await labelItem(models.items, it, people, stories);
          stats.items_labelled++;
          if (!label.mentions.length) { stats.items_not_about_anyone++; return null; }
          mentions = label.mentions;
          base = { kind: label.kind, summary_en: label.summary_en, language: label.language, story: label.story };
        }
        if (!mentions.length) return null;

        const nameOf = (id: string) => people.find((p) => p.id === id)?.name_en ?? id;
        const comments: NonNullable<IngestItem["comments"]> = [];
        const batches = Array.from({ length: Math.ceil(it.comments.length / COMMENT_BATCH) }, (_, i) =>
          it.comments.slice(i * COMMENT_BATCH, (i + 1) * COMMENT_BATCH));
        for (const batch of batches) {
          if (!timeLeft()) { complete = false; break; }
          const labels = await labelComments(
            models.comments,
            { title: it.title, summary: base.summary_en ?? it.title, about: mentions.map((m) => nameOf(m.person_id)) },
            batch,
            people,
          );
          batch.forEach((c, i) => comments.push({
            author: { id: c.authorId },
            text: c.text,
            published_at: c.publishedAt,
            likes: c.likes,
            label: labels[i].label,
            mentions: labels[i].mentions,
          }));
          stats.comments_labelled += batch.length;
        }

        return {
          platform: it.platform,
          url: it.url,
          author: { id: it.author.id, name: it.author.name, public: it.author.public, type: it.author.type },
          text: it.title && it.text ? `${it.title}\n\n${it.text}` : it.title || it.text,
          published_at: it.publishedAt,
          reactions: it.reactions,
          views: it.views,
          comments_listed: it.commentsListed,
          ...base,
          mentions,
          comments,
        };
      } catch (err) {
        complete = false;
        warn(`labelling ${it.url} failed: ${(err as Error).message}`);
        return null;
      }
    });

    // ── 4. Save ──
    const toSave = ready.filter((x): x is IngestItem => x !== null);
    for (let i = 0; i < toSave.length; i += INGEST_CHUNK) {
      const part = toSave.slice(i, i + INGEST_CHUNK);
      try {
        const r = await ingest(part);
        for (const k of Object.keys(r) as (keyof IngestResult)[]) stats[k] += r[k];
      } catch (err) {
        complete = false;
        warn(`saving ${part.length} items failed: ${(err as Error).message}`);
      }
    }
  } catch (err) {
    complete = false;
    warn(`run failed: ${(err as Error).message}`);
  }
  return finish();
}
