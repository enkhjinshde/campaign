import { adminQuery, pool } from "../db";
import { accountKey, commentKey } from "../fingerprint";
import { ingest, type IngestItem, type IngestResult } from "../ingest";
import type { Applied, ClaimedRow } from "./labels";
import type { QueuedComment, QueuedItem, RawItem } from "./types";

// The label queue between collection (automatic) and labelling (a Claude Code session).

/** A claimed batch not saved within this time is handed out again. */
const CLAIM_EXPIRES = "2 hours";
/** After this many claims an item is left alone and shown as stuck in `queue:status`. */
export const MAX_ATTEMPTS = 5;

const keyOf = (url: string, c: QueuedComment) => commentKey(url, c.authorKey, c.publishedAt, c.text);

/** Scrambles ids and drops private names, so the item can be stored. */
export function toQueued(raw: RawItem): QueuedItem {
  return {
    ...raw,
    author: {
      key: accountKey(raw.platform, raw.author.id),
      name: raw.author.public ? raw.author.name : null,
      type: raw.author.type,
      public: raw.author.public,
    },
    comments: raw.comments.map((c) => ({
      authorKey: accountKey(raw.platform, c.authorId),
      text: c.text,
      publishedAt: c.publishedAt,
      likes: c.likes,
    })),
  };
}

export type EnqueueStats = {
  items_found: number;
  items_queued: number;
  items_already_stored: number;
  comments_read: number;
  comments_already_stored: number;
  comments_queued: number;
};

/**
 * Adds collected items to the queue. Skips comments already saved or already queued,
 * and items that are saved and have no new comments. New comments on a queued item are
 * appended to it, never reordered, so a batch in progress stays valid.
 */
export async function enqueue(raw: RawItem[]): Promise<EnqueueStats> {
  const stats: EnqueueStats = {
    items_found: raw.length, items_queued: 0, items_already_stored: 0,
    comments_read: 0, comments_already_stored: 0, comments_queued: 0,
  };
  if (!raw.length) return stats;
  const items = raw.map(toQueued);
  const urls = items.map((i) => i.url);

  const stored = new Set((await adminQuery<{ url: string }>("select url from item where url = any($1)", [urls])).map((r) => r.url));
  const allKeys = items.flatMap((it) => it.comments.map((c) => keyOf(it.url, c)));
  const known = new Set(
    (await adminQuery<{ key_hash: string }>("select key_hash from comment where key_hash = any($1)", [allKeys])).map((r) => r.key_hash),
  );
  stats.comments_read = allKeys.length;

  const db = await pool.connect();
  try {
    await db.query("begin");
    const queued = new Map(
      (await db.query<{ url: string; item: QueuedItem; dropped: boolean }>(
        "select url, item, dropped_at is not null as dropped from label_queue where url = any($1) for update", [urls],
      )).rows.map((r) => [r.url, { ...r.item, dropped: r.dropped }]),
    );
    for (const it of items) {
      if (stored.has(it.url)) stats.items_already_stored++;
      const fresh = it.comments.filter((c) => !known.has(keyOf(it.url, c)));
      stats.comments_already_stored += it.comments.length - fresh.length;

      const prev = queued.get(it.url);
      if (prev?.dropped) continue;
      if (prev) {
        const inQueue = new Set(prev.comments.map((c) => keyOf(it.url, c)));
        const add = fresh.filter((c) => !inQueue.has(keyOf(it.url, c)));
        if (!add.length) continue;
        const { dropped: _, ...prevItem } = prev;
        const merged: QueuedItem = { ...prevItem, commentsListed: it.commentsListed ?? prev.commentsListed, comments: [...prev.comments, ...add] };
        await db.query("update label_queue set item = $2 where url = $1", [it.url, JSON.stringify(merged)]);
        stats.comments_queued += add.length;
        continue;
      }
      if (stored.has(it.url) && !fresh.length) continue;
      await db.query("insert into label_queue (url, item, stored) values ($1, $2, $3)", [
        it.url, JSON.stringify({ ...it, comments: fresh }), stored.has(it.url),
      ]);
      stats.items_queued++;
      stats.comments_queued += fresh.length;
    }
    await db.query("commit");
  } catch (err) {
    await db.query("rollback").catch(() => {});
    throw err;
  } finally {
    db.release();
  }
  return stats;
}

/** Takes the oldest free items, up to `maxItems`, for one labelling batch. */
export async function claimBatch(batchId: string, maxItems: number): Promise<ClaimedRow[]> {
  const rows = await adminQuery<{ id: string; url: string; item: QueuedItem; stored: boolean }>(
    `update label_queue set claimed_at = now(), claim_id = $1, attempts = attempts + 1
     where id in (
       select id from label_queue
       where dropped_at is null and attempts < $3
         and (claimed_at is null or claimed_at < now() - interval '${CLAIM_EXPIRES}')
       order by stored desc, queued_at limit $2 for update skip locked)
     returning id, url, item, stored`,
    [batchId, maxItems, MAX_ATTEMPTS],
  );
  const about = await storedMentions(rows.filter((r) => r.stored).map((r) => r.url));
  return rows
    .sort((a, b) => a.item.publishedAt.localeCompare(b.item.publishedAt))
    .map((r) => ({ ...r, about: about.get(r.url)?.mentions.map((m) => m.person_id) ?? [] }));
}

async function storedMentions(urls: string[]) {
  if (!urls.length) return new Map<string, { story_id: string | null; mentions: IngestItem["mentions"] }>();
  const rows = await adminQuery<{ url: string; story_id: string | null; mentions: IngestItem["mentions"] }>(
    `select i.url, i.story_id,
            coalesce(json_agg(json_build_object('person_id', m.person_id, 'sentiment', m.sentiment, 'topic', m.topic))
                     filter (where m.person_id is not null), '[]') as mentions
     from item i left join mention m on m.item_id = i.id where i.url = any($1) group by i.url, i.story_id`,
    [urls],
  );
  return new Map(rows.map((r) => [r.url, r]));
}

/** The claimed rows of a batch, as needed to apply answers. */
export async function loadClaimed(batchId: string) {
  const rows = await adminQuery<{ id: string; url: string; item: QueuedItem; stored: boolean }>(
    "select id, url, item, stored from label_queue where claim_id = $1",
    [batchId],
  );
  const old = await storedMentions(rows.filter((r) => r.stored).map((r) => r.url));
  return new Map(rows.map((r) => [r.id, {
    item: r.item,
    storedMentions: (old.get(r.url)?.mentions ?? []).map((m) => ({ ...m, topic: m.topic ?? undefined })),
    storyId: old.get(r.url)?.story_id ?? null,
  }]));
}

export type SaveStats = IngestResult & { dropped: number; retried: number; comments_left_in_queue: number; errors: string[] };

/** Saves labelled items, removes them from the queue, and keeps unlabelled comments queued. */
export async function completeBatch(applied: Applied): Promise<SaveStats> {
  const stats: SaveStats = {
    items: 0, comments_new: 0, comments_seen_before: 0, stories_created: 0, grouped_by_title: 0,
    grouped_by_text: 0, ungrouped: 0, dropped: 0, retried: 0, comments_left_in_queue: 0, errors: [],
  };
  const release = (ids: string[]) =>
    ids.length && adminQuery("update label_queue set claimed_at = null, claim_id = null where id = any($1)", [ids]);

  for (let i = 0; i < applied.save.length; i += 25) {
    const part = applied.save.slice(i, i + 25);
    try {
      const r = await ingest(part.map((p) => p.ingest));
      for (const k of Object.keys(r) as (keyof IngestResult)[]) stats[k] += r[k];
    } catch (err) {
      stats.errors.push(`saving ${part.length} items failed: ${(err as Error).message}`);
      await release(part.map((p) => p.queue_id));
      continue;
    }
    // Saved: keep any comments that were not in this batch (or arrived meanwhile).
    for (const p of part) {
      const [row] = await adminQuery<{ item: QueuedItem }>("select item from label_queue where id = $1", [p.queue_id]);
      if (!row) continue;
      const rest = row.item.comments.slice(p.comments_taken);
      if (!rest.length) {
        await adminQuery("delete from label_queue where id = $1", [p.queue_id]);
      } else {
        await adminQuery(
          "update label_queue set item = $2, stored = true, claimed_at = null, claim_id = null, attempts = 0 where id = $1",
          [p.queue_id, JSON.stringify({ ...row.item, comments: rest })],
        );
        stats.comments_left_in_queue += rest.length;
      }
    }
  }
  if (applied.drop.length) {
    await adminQuery(
      `update label_queue set dropped_at = now(), claimed_at = null, claim_id = null,
              item = jsonb_set(item, '{comments}', '[]') where id = any($1)`,
      [applied.drop],
    );
  }
  stats.dropped = applied.drop.length;
  await release(applied.retry.map((r) => r.queue_id));
  stats.retried = applied.retry.length;
  for (const r of applied.retry) stats.errors.push(r.reason);
  return stats;
}

export async function queueStatus() {
  const [s] = await adminQuery<{
    items: number; new_items: number; comments: number; claimed: number; stuck: number; oldest: Date | null;
  }>(
    `select count(*)::int as items,
            count(*) filter (where not stored)::int as new_items,
            coalesce(sum(jsonb_array_length(item->'comments')), 0)::int as comments,
            count(*) filter (where claimed_at > now() - interval '${CLAIM_EXPIRES}')::int as claimed,
            count(*) filter (where attempts >= $1)::int as stuck,
            min(queued_at) as oldest
     from label_queue where dropped_at is null`,
    [MAX_ATTEMPTS],
  );
  return s;
}
