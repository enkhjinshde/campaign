import { nameMatcher, searchTerms } from "../match";
import type { CollectContext, RawComment, RawItem, Source } from "../types";

// YouTube Data API v3. Free with a daily quota of 10,000 units:
//   search 100 units per page, every other call 1 unit.
// Per run: one or two searches per tracked person, plus 1 unit per 100 comments.

const API = "https://www.googleapis.com/youtube/v3";
const SEARCH_PAGES = Number(process.env.YT_SEARCH_PAGES ?? 2); // 50 videos each
const PEOPLE_PER_SEARCH = 5;
const MAX_COMMENT_PAGES = Number(process.env.YT_MAX_COMMENT_PAGES ?? 30); // 100 threads each
/** Channels with at least this many subscribers are public actors and keep their name. */
const PUBLIC_CHANNEL_SUBSCRIBERS = 1000;

export class YouTubeError extends Error {
  constructor(public status: number, public reason: string, message: string) {
    super(message);
  }
}

async function yt<T>(path: string, params: Record<string, string | number | undefined>): Promise<T> {
  const url = new URL(`${API}/${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
  url.searchParams.set("key", process.env.YOUTUBE_API_KEY!);
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const reason = body?.error?.errors?.[0]?.reason ?? "unknown";
    throw new YouTubeError(res.status, reason, `youtube ${path}: HTTP ${res.status} ${reason}`);
  }
  return res.json() as Promise<T>;
}

export const videoUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
export const videoIdFromUrl = (url: string) => new URL(url).searchParams.get("v");

const chunk = <T>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

type Snippet = { authorChannelId?: { value: string }; authorDisplayName?: string; textOriginal?: string; textDisplay?: string; publishedAt: string; likeCount?: number };

function toComment(s: Snippet): RawComment | null {
  const text = s.textOriginal ?? s.textDisplay ?? "";
  // The display name is only a fallback id; accountKey() scrambles it before storage.
  const authorId = s.authorChannelId?.value ?? (s.authorDisplayName ? `name:${s.authorDisplayName}` : null);
  if (!authorId) return null;
  return { authorId, text, publishedAt: s.publishedAt, likes: s.likeCount };
}

/** All comments and replies on a video, newest first, stopping at `since` for videos read before. */
async function readComments(videoId: string, since: Date | null, warn: (m: string) => void): Promise<RawComment[]> {
  const out: RawComment[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_COMMENT_PAGES; page++) {
    let data: {
      nextPageToken?: string;
      items: { id: string; snippet: { topLevelComment: { snippet: Snippet }; totalReplyCount: number }; replies?: { comments: { snippet: Snippet }[] } }[];
    };
    try {
      data = await yt("commentThreads", {
        part: "snippet,replies", videoId, maxResults: 100, order: "time", textFormat: "plainText", pageToken,
      });
    } catch (err) {
      if (err instanceof YouTubeError && (err.reason === "commentsDisabled" || err.status === 404)) return out;
      throw err;
    }
    let reachedOld = false;
    for (const t of data.items) {
      const top = t.snippet.topLevelComment.snippet;
      if (since && Date.parse(top.publishedAt) < since.getTime()) reachedOld = true;
      const c = toComment(top);
      if (c) out.push(c);
      const included = t.replies?.comments ?? [];
      if (t.snippet.totalReplyCount > included.length) {
        let replyToken: string | undefined;
        do {
          const r: { nextPageToken?: string; items: { snippet: Snippet }[] } = await yt("comments", {
            part: "snippet", parentId: t.id, maxResults: 100, textFormat: "plainText", pageToken: replyToken,
          });
          for (const x of r.items) { const rc = toComment(x.snippet); if (rc) out.push(rc); }
          replyToken = r.nextPageToken;
        } while (replyToken);
      } else {
        for (const x of included) { const rc = toComment(x.snippet); if (rc) out.push(rc); }
      }
    }
    pageToken = data.nextPageToken;
    if (!pageToken || reachedOld) return out;
  }
  warn(`youtube ${videoId}: stopped after ${MAX_COMMENT_PAGES * 100} comment threads`);
  return out;
}

async function searchVideos(ctx: CollectContext): Promise<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>(); // videoId -> people it was found for
  const add = (id: string, personId: string) => (found.get(id) ?? found.set(id, new Set()).get(id)!).add(personId);

  // Several people per search (names joined with YouTube's OR operator "|"), because a
  // search costs 100 of the 10,000 daily units. Who a video is about is decided later
  // from its title and description, and finally by the labeller.
  for (const group of chunk(ctx.people, PEOPLE_PER_SEARCH)) {
    const terms = group.flatMap(searchTerms);
    if (!terms.length) continue;
    const q = terms.map((t) => (t.includes(" ") ? `"${t}"` : t)).join("|");
    let pageToken: string | undefined;
    for (let page = 0; page < SEARCH_PAGES; page++) {
      const data: { nextPageToken?: string; items: { id: { videoId?: string } }[] } = await yt("search", {
        part: "id", type: "video", q, order: "date", maxResults: 50,
        publishedAfter: ctx.since.toISOString(), regionCode: "MN", relevanceLanguage: "mn", pageToken,
      });
      for (const it of data.items) if (it.id.videoId && !found.has(it.id.videoId)) found.set(it.id.videoId, new Set());
      pageToken = data.nextPageToken;
      if (!pageToken) break;
    }
  }

  // Uploads from the people's own channels count even when the title does not name them.
  for (const group of chunk(ctx.youtubeChannels, 50)) {
    const data: { items: { id: string; contentDetails: { relatedPlaylists: { uploads: string } } }[] } = await yt("channels", {
      part: "contentDetails", id: group.map((c) => c.channelId).join(","),
    });
    for (const ch of data.items) {
      const owner = group.find((c) => c.channelId === ch.id)!;
      const uploads: { items: { contentDetails: { videoId: string; videoPublishedAt?: string } }[] } = await yt("playlistItems", {
        part: "contentDetails", playlistId: ch.contentDetails.relatedPlaylists.uploads, maxResults: 50,
      });
      for (const u of uploads.items) {
        const at = u.contentDetails.videoPublishedAt;
        if (at && Date.parse(at) >= ctx.since.getTime()) add(u.contentDetails.videoId, owner.personId);
      }
    }
  }
  return found;
}

type Video = {
  id: string;
  snippet: { title: string; description: string; channelId: string; channelTitle: string; publishedAt: string };
  statistics: { viewCount?: string; likeCount?: string; commentCount?: string };
};

export const youtubeSource: Source = {
  name: "youtube",
  async collect(ctx) {
    if (!process.env.YOUTUBE_API_KEY) return null;
    const match = nameMatcher(ctx.people);

    const found = await searchVideos(ctx);
    const refresh = ctx.recentVideoUrls.map(videoIdFromUrl).filter((id): id is string => !!id && !found.has(id));
    const ids = [...found.keys(), ...refresh];

    const videos: Video[] = [];
    for (const group of chunk(ids, 50)) {
      const data: { items: Video[] } = await yt("videos", { part: "snippet,statistics", id: group.join(",") });
      videos.push(...data.items);
    }

    // Which uploaders are big enough to be public actors.
    const subscribers = new Map<string, number>();
    for (const group of chunk([...new Set(videos.map((v) => v.snippet.channelId))], 50)) {
      const data: { items: { id: string; statistics: { subscriberCount?: string; hiddenSubscriberCount?: boolean } }[] } =
        await yt("channels", { part: "statistics", id: group.join(",") });
      for (const c of data.items) subscribers.set(c.id, Number(c.statistics.subscriberCount ?? 0));
    }
    const official = new Set(ctx.youtubeChannels.map((c) => c.channelId));

    const out: RawItem[] = [];
    for (const v of videos) {
      const isRefresh = !found.has(v.id);
      // Names in the title or description, plus the owner for a tracked person's own channel.
      // A found video that names nobody is still kept: search also matches tags and captions,
      // and the labeller decides whether it is about anyone.
      const matched = new Set([...match(`${v.snippet.title}\n${v.snippet.description}`), ...(found.get(v.id) ?? [])]);
      const comments = await readComments(v.id, isRefresh ? ctx.since : null, ctx.warn);
      const isPublic = official.has(v.snippet.channelId) || (subscribers.get(v.snippet.channelId) ?? 0) >= PUBLIC_CHANNEL_SUBSCRIBERS;
      out.push({
        platform: "youtube",
        kind: "video",
        url: videoUrl(v.id),
        author: { id: v.snippet.channelId, name: v.snippet.channelTitle, type: "youtube channel", public: isPublic },
        title: v.snippet.title,
        text: v.snippet.description,
        publishedAt: v.snippet.publishedAt,
        views: v.statistics.viewCount ? Number(v.statistics.viewCount) : undefined,
        reactions: v.statistics.likeCount ? Number(v.statistics.likeCount) : undefined,
        commentsListed: v.statistics.commentCount ? Number(v.statistics.commentCount) : undefined,
        comments,
        matched: [...matched],
      });
    }
    ctx.log(`youtube: ${found.size} new videos found, ${refresh.length} recent videos re-read, ${out.reduce((n, i) => n + i.comments.length, 0)} comments read`);
    return out;
  },
};
