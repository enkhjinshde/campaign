import { z } from "zod";
import type { IngestItem } from "../ingest";
import type { Person, QueuedItem } from "./types";

// What a labeller (a Claude Code session, see .claude/skills/label-queue) is given and
// must hand back. The rules live here, in the batch file, so every session labels the same way.

export const TONES = ["positive", "neutral", "negative"] as const;
export const LABELS = ["specific_criticism", "general_criticism", "specific_support", "general_support", "share", "unclear"] as const;

export const RULES = `You label public political content for a Mongolian election monitoring tool.
Texts are mostly Mongolian (Cyrillic, sometimes Mongolian typed in Latin letters), sometimes English.

General rules:
- Tone is judged toward EACH person separately. A text can praise one person and attack another.
- "neutral" = reports facts or mentions the person without taking a side.
- Include a person only when the text is really about them. A different person who shares a
  name (another Энхбаяр, Ганбат ...), or a bare list of names with nothing said about them,
  does not count. When unsure, leave the person out.
- Read sarcasm and irony for what they mean, not their literal words.
- Never decide whether a claim is true. Describe claims; do not judge them.

For each item with needs = "item_and_comments":
- about: every listed person the item is really about, with sentiment and a 2-5 word English topic.
  Leave it empty when the item is not really about any listed person; it is then dropped.
- summary_en: one or two plain English sentences on what the item says.
- language: ISO code of the main language (mn, en ...).
- is_opinion: true for an opinion piece, column or blog-style post rather than reporting.
- story: reuse an existing story key (S3) when the item is about the same event or claim, even if
  worded differently; otherwise existing = null and give a short neutral English title_en.
  For an allegation start the title with "Claim:". is_rumour = true when the core of the item is
  an unproven allegation or claim about a person that is going around.

For every comment (both kinds of item):
- label, one of:
  specific_criticism  criticises a person with a concrete reason, act or claim
  general_criticism   insults, anger or rejection without a concrete reason
  specific_support    supports a person with a concrete reason, act or achievement
  general_support     praise or encouragement without a concrete reason
  share               only tags other people, shares, or reacts with emoji; no stance
  unclear             anything else, or the stance cannot be told
- about: the people the comment takes a stance on, with sentiment. A comment that attacks or
  praises without naming anyone is usually about the person the item is about.
- Return an entry for every comment number.`;

export const ANSWER_FORMAT = `{
  "batch_id": "<copy from the batch>",
  "items": [
    { "n": 1,
      "about": [{ "person": "P1", "sentiment": "negative", "topic": "corruption allegation" }],
      "summary_en": "...", "language": "mn", "is_opinion": false,
      "story": { "existing": null, "title_en": "Claim: ...", "is_rumour": true },
      "comments": [{ "n": 1, "label": "general_criticism", "about": [{ "person": "P1", "sentiment": "negative" }] }] },
    { "n": 2,
      "comments": [ ... ] }
  ]
}
(Item 2 is a "comments_only" item: give only n and comments.)`;

// ───────────── Batch (given to the labeller) ─────────────

export type BatchItem = {
  n: number;
  needs: "item_and_comments" | "comments_only";
  platform: string;
  kind: string;
  published_at: string;
  by: string;
  title: string;
  text: string;
  /** comments_only: who the item is already known to be about. */
  about?: string[];
  comments: { n: number; text: string }[];
  comments_note?: string;
};

/** Kept in a separate file beside the batch (the labeller never reads it), so answers can be turned back into database rows. */
export type BatchMeta = {
  batch_id: string;
  people: { key: string; id: string }[];
  stories: { key: string; id: string }[];
  items: { n: number; queue_id: string; url: string; comments_taken: number; stored: boolean }[];
};

export type Batch = {
  batch_id: string;
  instructions: string;
  answer_format: string;
  people: { key: string; name_mn: string; name_en: string; party: string | null; also_written: string[] }[];
  stories: { key: string; title: string; rumour: boolean }[];
  items: BatchItem[];
  _meta: BatchMeta;
};

export type ClaimedRow = { id: string; url: string; item: QueuedItem; stored: boolean; about: string[] };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function buildBatch(
  batchId: string,
  people: (Person & { party: string | null })[],
  stories: { id: string; title_en: string; is_rumour: boolean }[],
  rows: ClaimedRow[],
  commentBudget: number,
): Batch {
  const pKey = new Map(people.map((p, i) => [p.id, `P${i + 1}`]));
  let left = commentBudget;
  const items: BatchItem[] = [];
  const meta: BatchMeta["items"] = [];
  rows.forEach((r, i) => {
    const take = Math.max(0, Math.min(r.item.comments.length, left));
    left -= take;
    const total = r.item.comments.length;
    items.push({
      n: i + 1,
      needs: r.stored ? "comments_only" : "item_and_comments",
      platform: r.item.platform,
      kind: r.item.kind,
      published_at: r.item.publishedAt,
      by: r.item.author.name ?? `${r.item.platform} account`,
      title: r.item.title,
      text: clip(r.item.text, 6000),
      about: r.stored ? r.about.map((id) => pKey.get(id) ?? id) : undefined,
      comments: r.item.comments.slice(0, take).map((c, j) => ({ n: j + 1, text: clip(c.text.replace(/\s+/g, " "), 800) })),
      comments_note: take < total ? `comments 1-${take} of ${total} new ones; the rest come in a later batch` : undefined,
    });
    meta.push({ n: i + 1, queue_id: r.id, url: r.url, comments_taken: take, stored: r.stored });
  });
  return {
    batch_id: batchId,
    instructions: RULES,
    answer_format: ANSWER_FORMAT,
    people: people.map((p) => ({ key: pKey.get(p.id)!, name_mn: p.name_mn, name_en: p.name_en, party: p.party, also_written: p.aliases })),
    stories: stories.map((s, i) => ({ key: `S${i + 1}`, title: s.title_en, rumour: s.is_rumour })),
    items,
    _meta: {
      batch_id: batchId,
      people: people.map((p) => ({ key: pKey.get(p.id)!, id: p.id })),
      stories: stories.map((s, i) => ({ key: `S${i + 1}`, id: s.id })),
      items: meta,
    },
  };
}

// ───────────── Answers (from the labeller) ─────────────

const personTone = z.object({ person: z.string(), sentiment: z.enum(TONES) });

export const answerSchema = z.object({
  batch_id: z.string(),
  items: z.array(z.object({
    n: z.number().int(),
    about: z.array(personTone.extend({ topic: z.string().optional() })).optional(),
    summary_en: z.string().optional(),
    language: z.string().optional(),
    is_opinion: z.boolean().optional(),
    story: z.object({ existing: z.string().nullable(), title_en: z.string(), is_rumour: z.boolean() }).optional(),
    comments: z.array(z.object({ n: z.number().int(), label: z.enum(LABELS), about: z.array(personTone).default([]) })).default([]),
  })),
});
export type Answers = z.infer<typeof answerSchema>;

export type Applied = {
  /** Ready for ingest(). */
  save: { queue_id: string; comments_taken: number; ingest: IngestItem }[];
  /** Judged not about anyone tracked: removed from the queue. */
  drop: string[];
  /** Items the answers left out or got wrong: released for another try. */
  retry: { queue_id: string; reason: string }[];
};

/** Turns answers into ingest() input. Mistakes in one item never block the others. */
export function applyAnswers(
  meta: BatchMeta,
  answers: Answers,
  rows: Map<string, { item: QueuedItem; storedMentions: IngestItem["mentions"]; storyId: string | null }>,
): Applied {
  if (answers.batch_id !== meta.batch_id) throw new Error(`answers are for batch ${answers.batch_id}, not ${meta.batch_id}`);
  const person = new Map(meta.people.map((p) => [p.key.toUpperCase(), p.id]));
  const story = new Map(meta.stories.map((s) => [s.key.toUpperCase(), s.id]));
  const byN = new Map(answers.items.map((a) => [a.n, a]));
  const out: Applied = { save: [], drop: [], retry: [] };

  const people = <T extends { person: string }>(list: T[]) => {
    const seen = new Set<string>();
    return list.flatMap((a) => {
      const id = person.get(a.person.trim().toUpperCase());
      if (!id || seen.has(id)) return [];
      seen.add(id);
      return [{ ...a, person_id: id }];
    });
  };

  for (const m of meta.items) {
    const a = byN.get(m.n);
    const row = rows.get(m.queue_id);
    if (!row) continue; // removed from the queue meanwhile
    if (!a) { out.retry.push({ queue_id: m.queue_id, reason: `item ${m.n} missing from answers` }); continue; }
    const q = row.item;

    let mentions: IngestItem["mentions"];
    let base: Pick<IngestItem, "kind" | "summary_en" | "language" | "story">;
    if (m.stored) {
      mentions = row.storedMentions;
      base = { kind: q.kind, story: row.storyId ? { id: row.storyId } : undefined };
    } else {
      if (!a.about || !a.story || a.summary_en === undefined) {
        out.retry.push({ queue_id: m.queue_id, reason: `item ${m.n} needs about, summary_en and story` });
        continue;
      }
      mentions = people(a.about).map((x) => ({ person_id: x.person_id, sentiment: x.sentiment, topic: x.topic }));
      if (!mentions.length) { out.drop.push(m.queue_id); continue; }
      const existing = a.story.existing ? story.get(a.story.existing.trim().toUpperCase()) : undefined;
      base = {
        kind: q.kind === "video" ? "video" : a.is_opinion ? "blog" : "news",
        summary_en: a.summary_en,
        language: a.language,
        story: existing ? { id: existing } : { title: a.story.title_en, is_rumour: a.story.is_rumour },
      };
    }

    const labelOf = new Map(a.comments.map((c) => [c.n, c]));
    const comments = q.comments.slice(0, m.comments_taken).map((c, i) => {
      const got = labelOf.get(i + 1);
      return {
        author: { key: c.authorKey },
        text: c.text,
        published_at: c.publishedAt,
        likes: c.likes,
        label: got?.label ?? ("unclear" as const),
        mentions: got ? people(got.about).map((x) => ({ person_id: x.person_id, sentiment: x.sentiment })) : [],
      };
    });

    out.save.push({
      queue_id: m.queue_id,
      comments_taken: m.comments_taken,
      ingest: {
        platform: q.platform,
        url: q.url,
        author: { key: q.author.key, name: q.author.name ?? undefined, public: q.author.public, type: q.author.type },
        text: q.title && q.text ? `${q.title}\n\n${q.text}` : q.title || q.text,
        published_at: q.publishedAt,
        reactions: q.reactions,
        views: q.views,
        comments_listed: q.commentsListed,
        ...base,
        mentions,
        comments,
      },
    });
  }
  return out;
}
