import type { PoolClient } from "pg";
import { pool } from "./db";
import { accountKey, commentKey, textFingerprint } from "./fingerprint";

// Intake for the shared pool: posts, every comment that could be read, and the
// accounts behind them. Used by the collectors, the daily analysis run and file uploads.

const PLATFORMS = ["facebook", "x", "youtube", "tiktok", "news", "threads", "instagram"] as const;
const KINDS = ["news", "blog", "post", "tweet", "video"] as const;
const TONES = ["positive", "neutral", "negative"] as const;
const LABELS = ["specific_criticism", "general_criticism", "specific_support", "general_support", "share", "unclear"] as const;
const STATUSES = ["unverified", "confirmed_true", "confirmed_false", "misleading"] as const;

export type IngestAuthor = {
  /** The platform's own id or handle. Scrambled before storage; never stored as given. */
  id?: string;
  /** Already scrambled id (accountKey). Used by the daily run's queue instead of `id`. */
  key?: string;
  /** Kept only when `public` is true (outlet, page, politician, journalist). */
  name?: string;
  public?: boolean;
  type?: string;
  profile?: { joined_at?: string; followers?: number; following?: number; total_posts?: number; locked?: boolean };
};
export type IngestMention = { person_id: string; sentiment: (typeof TONES)[number]; topic?: string };
export type IngestComment = {
  author: IngestAuthor;
  text?: string;
  published_at: string;
  likes?: number;
  label?: (typeof LABELS)[number];
  mentions?: IngestMention[];
};
export type IngestItem = {
  platform: (typeof PLATFORMS)[number];
  kind: (typeof KINDS)[number];
  url?: string;
  author: IngestAuthor;
  text?: string;
  summary_en?: string;
  language?: string;
  published_at: string;
  reactions?: number;
  /** How many comments the platform lists, whether or not all could be read. */
  comments_listed?: number;
  shares?: number;
  views?: number;
  /** Give `id` to file under a known story, `title` to match or create one, or leave out to match by text. */
  story?: { id?: string; title?: string; is_rumour?: boolean; status?: (typeof STATUSES)[number] };
  mentions: IngestMention[];
  comments?: IngestComment[];
};

export type IngestResult = {
  items: number;
  comments_new: number;
  comments_seen_before: number;
  stories_created: number;
  grouped_by_title: number;
  grouped_by_text: number;
  ungrouped: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const oneOf = (list: readonly string[], v: unknown) => typeof v === "string" && list.includes(v);
const isDate = (v: unknown) => typeof v === "string" && !Number.isNaN(Date.parse(v));

/** Returns the first problem found, or null when the batch is well-formed. */
export function validate(body: unknown): string | null {
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items) || items.length === 0) return "items must be a non-empty list";
  if (items.length > 500) return "send at most 500 items per request";
  for (const [i, it] of items.entries()) {
    const at = `items[${i}]`;
    if (!oneOf(PLATFORMS, it?.platform)) return `${at}.platform is not a known platform`;
    if (!oneOf(KINDS, it?.kind)) return `${at}.kind must be one of ${KINDS.join(", ")}`;
    if (!isDate(it?.published_at)) return `${at}.published_at is not a date`;
    if (typeof it?.author?.id !== "string" || !it.author.id) return `${at}.author.id is required`;
    if (!Array.isArray(it?.mentions) || it.mentions.length === 0) return `${at}.mentions must name at least one person`;
    if (it.story?.id && !UUID.test(it.story.id)) return `${at}.story.id is not a valid id`;
    if (it.story?.status && !oneOf(STATUSES, it.story.status)) return `${at}.story.status is not valid`;
    const mentionProblem = (list: IngestMention[], where: string) => {
      for (const [j, m] of list.entries()) {
        if (!UUID.test(m?.person_id ?? "")) return `${where}[${j}].person_id is not a valid id`;
        if (!oneOf(TONES, m?.sentiment)) return `${where}[${j}].sentiment must be positive, neutral or negative`;
      }
      return null;
    };
    const p = mentionProblem(it.mentions, `${at}.mentions`);
    if (p) return p;
    for (const [k, c] of (it.comments ?? []).entries()) {
      const cat = `${at}.comments[${k}]`;
      if (typeof c?.author?.id !== "string" || !c.author.id) return `${cat}.author.id is required`;
      if (!isDate(c?.published_at)) return `${cat}.published_at is not a date`;
      if (c.label && !oneOf(LABELS, c.label)) return `${cat}.label is not valid`;
      const cp = mentionProblem(c.mentions ?? [], `${cat}.mentions`);
      if (cp) return cp;
    }
  }
  return null;
}

/** The scrambled id of an author: given directly, or made from the platform id. */
function authorKey(platform: string, author: IngestAuthor): string {
  if (author.key) return author.key;
  if (!author.id) throw new Error("an author needs an id or a key");
  return accountKey(platform, author.id);
}

async function upsertAccount(db: PoolClient, platform: string, author: IngestAuthor): Promise<string> {
  const isPublic = author.public === true;
  const p = author.profile;
  const { rows } = await db.query(
    `insert into account (platform, key_hash, is_public, display_name, account_type,
                          joined_at, followers, following, total_posts, profile_locked, profile_read_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, case when $11 then now() end)
     on conflict (platform, key_hash) do update set
       is_public      = account.is_public or excluded.is_public,
       display_name   = coalesce(excluded.display_name, account.display_name),
       account_type   = coalesce(excluded.account_type, account.account_type),
       joined_at      = coalesce(excluded.joined_at, account.joined_at),
       followers      = coalesce(excluded.followers, account.followers),
       following      = coalesce(excluded.following, account.following),
       total_posts    = coalesce(excluded.total_posts, account.total_posts),
       profile_locked = coalesce(excluded.profile_locked, account.profile_locked),
       profile_read_at = coalesce(excluded.profile_read_at, account.profile_read_at)
     returning id`,
    [
      platform,
      authorKey(platform, author),
      isPublic,
      isPublic ? (author.name ?? null) : null, // a private person's name never reaches the database
      author.type ?? null,
      p?.joined_at ?? null,
      p?.followers ?? null,
      p?.following ?? null,
      p?.total_posts ?? null,
      p?.locked ?? null,
      Boolean(p),
    ],
  );
  return rows[0].id;
}

/**
 * Decides which story an item belongs to. In order:
 *  1. a story id given by the caller
 *  2. a title given by the caller: reuse a story with a near-identical title, else create it
 *  3. the same text as an item already filed under a story (reposts and copies)
 *  4. text that closely matches an existing story title
 * Anything left stays ungrouped for the analysis run to decide. Grouping by
 * meaning ("same story, different words") is that run's job, not this function's.
 */
async function resolveStory(db: PoolClient, it: IngestItem, textHash: string | null, result: IngestResult): Promise<string | null> {
  if (it.story?.id) return it.story.id;

  if (it.story?.title) {
    const found = await db.query(
      `select id from story where similarity(title_en, $1) > 0.6 order by similarity(title_en, $1) desc limit 1`,
      [it.story.title],
    );
    if (found.rows[0]) {
      result.grouped_by_title++;
      return found.rows[0].id;
    }
    const made = await db.query(
      `insert into story (title_en, is_rumour, status, first_seen_at) values ($1, $2, $3, $4) returning id`,
      [it.story.title, it.story.is_rumour ?? false, it.story.status ?? "unverified", it.published_at],
    );
    result.stories_created++;
    return made.rows[0].id;
  }

  if (textHash) {
    const same = await db.query(
      `select story_id from item where text_hash = $1 and story_id is not null order by published_at limit 1`,
      [textHash],
    );
    if (same.rows[0]) {
      result.grouped_by_text++;
      return same.rows[0].story_id;
    }
  }

  const text = it.summary_en ?? it.text;
  if (text) {
    const near = await db.query(
      `select id from story
       where first_seen_at >= $2::timestamptz - interval '30 days' and word_similarity(title_en, $1) > 0.7
       order by word_similarity(title_en, $1) desc limit 1`,
      [text, it.published_at],
    );
    if (near.rows[0]) {
      result.grouped_by_text++;
      return near.rows[0].id;
    }
  }

  result.ungrouped++;
  return null;
}

/** Stores one batch in a single transaction: all of it lands, or none of it. */
export async function ingest(items: IngestItem[]): Promise<IngestResult> {
  const result: IngestResult = {
    items: 0, comments_new: 0, comments_seen_before: 0,
    stories_created: 0, grouped_by_title: 0, grouped_by_text: 0, ungrouped: 0,
  };
  const db = await pool.connect();
  try {
    await db.query("begin");
    for (const it of items) {
      const accountId = await upsertAccount(db, it.platform, it.author);
      const textHash = textFingerprint(it.text);
      const storyId = await resolveStory(db, it, textHash, result);
      const authorLabel = it.author.public && it.author.name ? it.author.name : `${it.platform} account`;

      const params = [
        it.platform, it.kind, it.url ?? null, accountId, authorLabel, it.author.type ?? null,
        it.text ?? null, it.summary_en ?? null, it.language ?? null, it.published_at,
        it.reactions ?? null, it.comments_listed ?? null, it.shares ?? null, it.views ?? null,
        storyId, textHash,
      ];
      const saved = await db.query(
        `insert into item (platform, kind, url, account_id, author_label, author_type, text_original, summary_en,
                           language, published_at, reactions, comments, shares, views, story_id, text_hash)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         on conflict (url) do update set
           reactions = coalesce(excluded.reactions, item.reactions),
           comments  = coalesce(excluded.comments, item.comments),
           shares    = coalesce(excluded.shares, item.shares),
           views     = coalesce(excluded.views, item.views),
           story_id  = coalesce(item.story_id, excluded.story_id),
           collected_at = now()
         returning id`,
        params,
      );
      const itemId: string = saved.rows[0].id;
      result.items++;

      for (const m of it.mentions) {
        await db.query(
          `insert into mention (item_id, person_id, sentiment, topic) values ($1, $2, $3, $4)
           on conflict (item_id, person_id) do update set sentiment = excluded.sentiment, topic = coalesce(excluded.topic, mention.topic)`,
          [itemId, m.person_id, m.sentiment, m.topic ?? null],
        );
      }

      for (const c of it.comments ?? []) {
        const commenter = await upsertAccount(db, it.platform, c.author);
        const key = commentKey(it.url ?? itemId, authorKey(it.platform, c.author), c.published_at, c.text);
        const made = await db.query(
          `insert into comment (item_id, account_id, key_hash, text_original, published_at, likes, label, text_hash)
           values ($1, $2, $3, $4, $5, $6, $7, $8)
           on conflict (key_hash) do nothing returning id`,
          [itemId, commenter, key, c.text ?? null, c.published_at, c.likes ?? null, c.label ?? "unclear", textFingerprint(c.text)],
        );
        if (!made.rows[0]) {
          result.comments_seen_before++;
          continue;
        }
        result.comments_new++;
        for (const m of c.mentions ?? []) {
          await db.query(
            `insert into comment_mention (comment_id, person_id, sentiment) values ($1, $2, $3) on conflict do nothing`,
            [made.rows[0].id, m.person_id, m.sentiment],
          );
        }
      }
    }
    await db.query("commit");
    return result;
  } catch (err) {
    await db.query("rollback").catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}
