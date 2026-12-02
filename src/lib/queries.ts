import type { Query } from "./db";

export type TrackRole = "subject" | "opponent";
export type Tone = "positive" | "neutral" | "negative";

export type PersonStats = {
  id: string;
  nameEn: string;
  nameMn: string;
  party: string | null;
  role: TrackRole;
  talking: number;
  talkingBefore: number;
  followers: number;
  positive: number;
  neutral: number;
  negative: number;
  mentions: number;
  /** (positive - negative) / mentions, from -1 to 1. Null when there are no mentions. */
  net: number | null;
  /** Share of all tracked mentions, 0 to 1. */
  voice: number;
  /** Change in people talking across the window, as a fraction. */
  trend: number | null;
};

export type HistoryPoint = { personId: string; bucket: Date; talking: number };

export const WINDOW_DAYS = 7;

/** Everyone this tenant tracks, with the comparison numbers. Computed in SQL, not estimated. */
export async function getComparison(q: Query, days = WINDOW_DAYS): Promise<PersonStats[]> {
  const tracked = await q<{
    id: string;
    name_en: string;
    name_mn: string;
    party: string | null;
    role: TrackRole;
  }>(
    `select p.id, p.name_en, p.name_mn, p.party, tp.role
     from tracked_person tp join person p on p.id = tp.person_id`,
  );
  const ids = tracked.map((t) => t.id);
  if (ids.length === 0) return [];

  const latest = await q<{ person_id: string; talking: number; followers: number }>(
    `select c.person_id, coalesce(sum(s.talking_about), 0)::int as talking, coalesce(sum(s.followers), 0)::int as followers
     from channel c
     join lateral (select talking_about, followers from snapshot
                   where channel_id = c.id order by taken_at desc limit 1) s on true
     where c.person_id = any($1::uuid[]) group by c.person_id`,
    [ids],
  );
  const before = await q<{ person_id: string; talking: number }>(
    `select c.person_id, coalesce(sum(s.talking_about), 0)::int as talking
     from channel c
     join lateral (select talking_about from snapshot
                   where channel_id = c.id and taken_at >= now() - make_interval(days => $2)
                   order by taken_at asc limit 1) s on true
     where c.person_id = any($1::uuid[]) group by c.person_id`,
    [ids, days],
  );
  const tones = await q<{ person_id: string; sentiment: Tone; n: number }>(
    `select m.person_id, m.sentiment, count(*)::int as n
     from mention m join item i on i.id = m.item_id
     where m.person_id = any($1::uuid[]) and i.published_at >= now() - make_interval(days => $2)
     group by m.person_id, m.sentiment`,
    [ids, days],
  );

  const stats = tracked.map((t) => {
    const now = latest.find((r) => r.person_id === t.id);
    const then = before.find((r) => r.person_id === t.id);
    const count = (tone: Tone) => tones.find((r) => r.person_id === t.id && r.sentiment === tone)?.n ?? 0;
    const positive = count("positive");
    const neutral = count("neutral");
    const negative = count("negative");
    const mentions = positive + neutral + negative;
    const talking = now?.talking ?? 0;
    const talkingBefore = then?.talking ?? 0;
    return {
      id: t.id,
      nameEn: t.name_en,
      nameMn: t.name_mn,
      party: t.party,
      role: t.role,
      talking,
      talkingBefore,
      followers: now?.followers ?? 0,
      positive,
      neutral,
      negative,
      mentions,
      net: mentions ? (positive - negative) / mentions : null,
      voice: 0,
      trend: talkingBefore ? (talking - talkingBefore) / talkingBefore : null,
    };
  });

  const total = stats.reduce((sum, s) => sum + s.mentions, 0);
  for (const s of stats) s.voice = total ? s.mentions / total : 0;
  return stats.sort((x, y) => y.talking - x.talking);
}

/** People talking per person in 12-hour buckets: the AM/PM history chart. */
export async function getHistory(q: Query, ids: string[], days = WINDOW_DAYS): Promise<HistoryPoint[]> {
  if (ids.length === 0) return [];
  const rows = await q<{ person_id: string; bucket: Date; talking: number }>(
    `select person_id, bucket, sum(talking)::int as talking from (
       select distinct on (c.id, date_bin('12 hours', s.taken_at, timestamptz '2000-01-01'))
              c.person_id,
              date_bin('12 hours', s.taken_at, timestamptz '2000-01-01') as bucket,
              coalesce(s.talking_about, 0) as talking
       from snapshot s join channel c on c.id = s.channel_id
       where c.person_id = any($1::uuid[]) and s.taken_at >= now() - make_interval(days => $2)
       order by c.id, date_bin('12 hours', s.taken_at, timestamptz '2000-01-01'), s.taken_at desc
     ) latest_per_bucket
     group by person_id, bucket order by bucket`,
    [ids, days],
  );
  return rows.map((r) => ({ personId: r.person_id, bucket: new Date(r.bucket), talking: r.talking }));
}

export type TopicRow = { topic: string; positive: number; neutral: number; negative: number; total: number };

export async function getTopics(q: Query, personId: string, days = WINDOW_DAYS): Promise<TopicRow[]> {
  return q<TopicRow>(
    `select coalesce(m.topic, 'Other') as topic,
            count(*) filter (where m.sentiment = 'positive')::int as positive,
            count(*) filter (where m.sentiment = 'neutral')::int  as neutral,
            count(*) filter (where m.sentiment = 'negative')::int as negative,
            count(*)::int as total
     from mention m join item i on i.id = m.item_id
     where m.person_id = $1 and i.published_at >= now() - make_interval(days => $2)
     group by 1 order by total desc`,
    [personId, days],
  );
}

export type ItemRow = {
  id: string;
  platform: string;
  url: string | null;
  author_label: string;
  summary_en: string | null;
  published_at: Date;
  reactions: number | null;
  sentiment: Tone;
};

export async function getRecentItems(q: Query, personId: string, limit = 12): Promise<ItemRow[]> {
  return q<ItemRow>(
    `select i.id, i.platform, i.url, i.author_label, i.summary_en, i.published_at, i.reactions, m.sentiment
     from mention m join item i on i.id = m.item_id
     where m.person_id = $1 order by i.published_at desc limit $2`,
    [personId, limit],
  );
}

export type RumourRow = {
  id: string;
  claim: string;
  first_seen_at: Date | null;
  status: "unverified" | "confirmed_true" | "confirmed_false" | "misleading";
  risk: "low" | "medium" | "high";
  coordination: "low" | "medium" | "high";
  evidence: string | null;
};

export async function getRumours(q: Query, personId: string): Promise<RumourRow[]> {
  return q<RumourRow>(
    `select id, claim, first_seen_at, status, risk, coordination, evidence
     from rumour where person_id = $1 order by first_seen_at desc nulls last`,
    [personId],
  );
}

export type AdviceRow = { id: string; title: string; body: string; measure: string | null };

export async function getAdvice(q: Query, personId: string): Promise<AdviceRow[]> {
  return q<AdviceRow>(
    "select id, title, body, measure from advice_note where person_id = $1 order by created_at",
    [personId],
  );
}

// ───────────── Stories: items that say the same thing, grouped under one title ─────────────

export const STORY_DAYS = 14;
export type Kind = "news" | "blog" | "post" | "tweet" | "video";
type Level = "low" | "medium" | "high";

export type KindTotal = { kind: Kind; total: number; positive: number; negative: number };

/** Items about one person, counted by kind and tone. */
export async function getKindTotals(q: Query, personId: string, days = STORY_DAYS): Promise<KindTotal[]> {
  return q<KindTotal>(
    `select i.kind,
            count(*)::int as total,
            count(*) filter (where m.sentiment = 'positive')::int as positive,
            count(*) filter (where m.sentiment = 'negative')::int as negative
     from mention m join item i on i.id = m.item_id
     where m.person_id = $1 and i.published_at >= now() - make_interval(days => $2)
     group by i.kind`,
    [personId, days],
  );
}

export type StoryRow = {
  id: string;
  title_en: string;
  title_mn: string | null;
  is_rumour: boolean;
  status: RumourRow["status"];
  first_seen_at: Date;
  last_seen_at: Date;
  items: number;
  news: number;
  blog: number;
  post: number;
  tweet: number;
  video: number;
  positive: number;
  neutral: number;
  negative: number;
  reactions: number;
  /** This workspace's own assessment, when one has been written. */
  risk: Level | null;
  coordination: Level | null;
};

/** Every story about one person, rumours first, biggest first. */
export async function getStories(q: Query, personId: string, days = STORY_DAYS): Promise<StoryRow[]> {
  return q<StoryRow>(
    `select s.id, s.title_en, s.title_mn, s.is_rumour, s.status, s.first_seen_at,
            max(i.published_at) as last_seen_at,
            count(*)::int as items,
            count(*) filter (where i.kind = 'news')::int  as news,
            count(*) filter (where i.kind = 'blog')::int  as blog,
            count(*) filter (where i.kind = 'post')::int  as post,
            count(*) filter (where i.kind = 'tweet')::int as tweet,
            count(*) filter (where i.kind = 'video')::int as video,
            count(*) filter (where m.sentiment = 'positive')::int as positive,
            count(*) filter (where m.sentiment = 'neutral')::int  as neutral,
            count(*) filter (where m.sentiment = 'negative')::int as negative,
            coalesce(sum(i.reactions), 0)::int as reactions,
            (select r.risk from rumour r where r.story_id = s.id limit 1) as risk,
            (select r.coordination from rumour r where r.story_id = s.id limit 1) as coordination
     from mention m
     join item i on i.id = m.item_id
     join story s on s.id = i.story_id
     where m.person_id = $1 and i.published_at >= now() - make_interval(days => $2)
     group by s.id
     order by s.is_rumour desc, count(*) desc`,
    [personId, days],
  );
}

export type StoryItem = {
  story_id: string;
  id: string;
  kind: Kind;
  url: string | null;
  author_label: string;
  summary_en: string | null;
  published_at: Date;
  reactions: number | null;
  sentiment: Tone;
};

/** The most-reacted items of each story, for the "show items" rows. */
export async function getStoryItems(q: Query, personId: string, perStory = 5, days = STORY_DAYS): Promise<StoryItem[]> {
  return q<StoryItem>(
    `select story_id, id, kind, url, author_label, summary_en, published_at, reactions, sentiment from (
       select i.story_id, i.id, i.kind, i.url, i.author_label, i.summary_en, i.published_at, i.reactions, m.sentiment,
              row_number() over (partition by i.story_id order by i.reactions desc nulls last) as rn
       from mention m join item i on i.id = m.item_id
       where m.person_id = $1 and i.story_id is not null
         and i.published_at >= now() - make_interval(days => $3)
     ) ranked where rn <= $2 order by story_id, rn`,
    [personId, perStory, days],
  );
}

export type RumourStart = {
  person_id: string;
  id: string;
  title_en: string;
  status: RumourRow["status"];
  first_seen_at: Date;
};

/** When each rumour about each tracked person first appeared. Public data only. */
export async function getRumourStarts(q: Query, ids: string[], days = STORY_DAYS): Promise<RumourStart[]> {
  if (ids.length === 0) return [];
  return q<RumourStart>(
    `select distinct m.person_id, s.id, s.title_en, s.status, s.first_seen_at
     from story s
     join item i on i.story_id = s.id
     join mention m on m.item_id = i.id
     where s.is_rumour and m.person_id = any($1::uuid[])
       and s.first_seen_at >= now() - make_interval(days => $2)
     order by s.first_seen_at`,
    [ids, days],
  );
}

// ───────────── Comments and the accounts behind them ─────────────

/** Number of warning signs on an account, from the account_signals view (alias s). */
const SIGNS = `(s.repeats_own_text::int + s.shares_copied_text::int + s.posts_in_bursts::int + s.always_one_side::int
              + s.joined_recently::int + s.very_high_volume::int + s.very_few_followers::int)`;
/** "Several signs" starts here. One sign alone is common among ordinary people. */
export const SEVERAL_SIGNS = 2;

export type CommentOverview = {
  read: number;
  listed: number;
  positive: number;
  negative: number;
  accounts: number;
  fromFlagged: number;
};

/** All comments about one person: how many were read, of how many listed, and by how many accounts. */
export async function getCommentOverview(q: Query, personId: string, days = STORY_DAYS): Promise<CommentOverview> {
  const [read] = await q<Omit<CommentOverview, "listed">>(
    `select count(*)::int as read,
            count(*) filter (where cm.sentiment = 'positive')::int as positive,
            count(*) filter (where cm.sentiment = 'negative')::int as negative,
            count(distinct c.account_id)::int as accounts,
            count(*) filter (where ${SIGNS} >= ${SEVERAL_SIGNS})::int as "fromFlagged"
     from comment_mention cm
     join comment c on c.id = cm.comment_id
     join account_signals s on s.account_id = c.account_id
     where cm.person_id = $1 and c.published_at >= now() - make_interval(days => $2)`,
    [personId, days],
  );
  const [listed] = await q<{ listed: number }>(
    `select coalesce(sum(i.comments), 0)::int as listed
     from mention m join item i on i.id = m.item_id
     where m.person_id = $1 and i.published_at >= now() - make_interval(days => $2)`,
    [personId, days],
  );
  return { ...read, listed: Math.max(listed.listed, read.read) };
}

export type StoryComments = { story_id: string; read: number; listed: number; flagged: number };

export async function getStoryComments(q: Query, personId: string, days = STORY_DAYS): Promise<StoryComments[]> {
  return q<StoryComments>(
    `select l.story_id, coalesce(r.read, 0)::int as read, greatest(l.listed, coalesce(r.read, 0))::int as listed,
            coalesce(r.flagged, 0)::int as flagged
     from (
       select i.story_id, coalesce(sum(i.comments), 0) as listed
       from mention m join item i on i.id = m.item_id
       where m.person_id = $1 and i.story_id is not null and i.published_at >= now() - make_interval(days => $2)
       group by i.story_id
     ) l
     left join (
       select i.story_id, count(*) as read, count(*) filter (where ${SIGNS} >= ${SEVERAL_SIGNS}) as flagged
       from comment_mention cm
       join comment c on c.id = cm.comment_id
       join item i on i.id = c.item_id
       join account_signals s on s.account_id = c.account_id
       where cm.person_id = $1 and i.story_id is not null
       group by i.story_id
     ) r on r.story_id = l.story_id`,
    [personId, days],
  );
}

export async function getUngroupedCount(q: Query, personId: string, days = STORY_DAYS): Promise<number> {
  const [row] = await q<{ n: number }>(
    `select count(*)::int as n from mention m join item i on i.id = m.item_id
     where m.person_id = $1 and i.story_id is null and i.published_at >= now() - make_interval(days => $2)`,
    [personId, days],
  );
  return row.n;
}

export type LabelCount = { platform: string; label: string; n: number };

/** What the comments do (the six labels), per platform. */
export async function getLabelsByPlatform(q: Query, personId: string): Promise<LabelCount[]> {
  return q<LabelCount>(
    `select i.platform::text, c.label::text, count(*)::int as n
     from comment_mention cm join comment c on c.id = cm.comment_id join item i on i.id = c.item_id
     where cm.person_id = $1 group by i.platform, c.label`,
    [personId],
  );
}

export type SignBucket = { signs: number; accounts: number; acts: number };

/** How many ordinary accounts that wrote about this person show 0, 1, 2 or 3+ warning signs. */
export async function getSignDistribution(q: Query, personId: string): Promise<SignBucket[]> {
  return q<SignBucket>(
    `select least(${SIGNS}, 3)::int as signs, count(*)::int as accounts, sum(t.total)::int as acts
     from account_person_tone t
     join account a on a.id = t.account_id
     join account_signals s on s.account_id = a.id
     where t.person_id = $1 and not a.is_public
     group by 1 order by 1`,
    [personId],
  );
}

export type WatchedAccount = {
  id: string;
  platform: string;
  tag: string;
  joined_at: Date | null;
  followers: number | null;
  total_posts: number | null;
  total: number;
  positive: number;
  negative: number;
  stories: number;
  signs: number;
  repeats_own_text: boolean;
  shares_copied_text: boolean;
  posts_in_bursts: boolean;
  always_one_side: boolean;
  joined_recently: boolean;
  very_high_volume: boolean;
  very_few_followers: boolean;
};

/** Ordinary accounts with several warning signs. Identified by a short tag, never a name. */
export async function getAccountsToWatch(q: Query, personId: string, limit = 15): Promise<WatchedAccount[]> {
  return q<WatchedAccount>(
    `select a.id, a.platform::text, left(a.key_hash, 6) as tag, a.joined_at, a.followers, a.total_posts,
            t.total, t.positive, t.negative, s.stories, ${SIGNS}::int as signs,
            s.repeats_own_text, s.shares_copied_text, s.posts_in_bursts, s.always_one_side,
            s.joined_recently, s.very_high_volume, s.very_few_followers
     from account_person_tone t
     join account a on a.id = t.account_id
     join account_signals s on s.account_id = a.id
     where t.person_id = $1 and not a.is_public and ${SIGNS} >= ${SEVERAL_SIGNS}
     order by ${SIGNS} desc, t.total desc limit $2`,
    [personId, limit],
  );
}

export type CopiedText = { accounts: number; acts: number; first_at: Date; last_at: Date; sample: string | null; story: string | null };

/** Texts used by three or more accounts, where at least one use is about this person. */
export async function getCopiedTexts(q: Query, personId: string): Promise<CopiedText[]> {
  return q<CopiedText>(
    `select ct.accounts, ct.acts, ct.first_at, ct.last_at,
            (select c.text_original from comment c where c.text_hash = ct.text_hash limit 1) as sample,
            (select st.title_en from comment c join item i on i.id = c.item_id join story st on st.id = i.story_id
             where c.text_hash = ct.text_hash limit 1) as story
     from copied_text ct
     where exists (select 1 from comment c join comment_mention cm on cm.comment_id = c.id
                   where c.text_hash = ct.text_hash and cm.person_id = $1)
     order by ct.accounts desc`,
    [personId],
  );
}

export type Alignment = { person_id: string; against_us_for_them: number; for_us_against_them: number };

/**
 * Ordinary accounts that take opposite sides on our candidate and an opponent.
 * Counted only when an account wrote 3+ times about each and 80%+ of it points one way.
 */
export async function getAlignment(q: Query, subjectId: string, opponentIds: string[]): Promise<Alignment[]> {
  if (opponentIds.length === 0) return [];
  return q<Alignment>(
    `select y.person_id,
            count(*) filter (where x.negative >= 0.8 * x.total and y.positive >= 0.8 * y.total)::int as against_us_for_them,
            count(*) filter (where x.positive >= 0.8 * x.total and y.negative >= 0.8 * y.total)::int as for_us_against_them
     from account_person_tone x
     join account_person_tone y using (account_id)
     join account a on a.id = x.account_id
     where x.person_id = $1 and y.person_id = any($2::uuid[]) and x.total >= 3 and y.total >= 3 and not a.is_public
     group by y.person_id`,
    [subjectId, opponentIds],
  );
}

export type NamedSource = { display_name: string; account_type: string | null; total: number; positive: number; neutral: number; negative: number };

/** Public actors (outlets, pages, named figures) and their tone toward this person. */
export async function getNamedSources(q: Query, personId: string, limit = 12): Promise<NamedSource[]> {
  return q<NamedSource>(
    `select a.display_name, a.account_type, t.total, t.positive, t.neutral, t.negative
     from account_person_tone t join account a on a.id = t.account_id
     where t.person_id = $1 and a.is_public and a.display_name is not null
     order by t.total desc limit $2`,
    [personId, limit],
  );
}
