// Shapes passed between the steps of the daily run: collect -> label -> ingest.

export type Person = {
  id: string;
  name_mn: string;
  name_en: string;
  aliases: string[];
};

/**
 * Who published an item. The name is stored only when `public` is true
 * (outlets, pages, sizeable channels); otherwise only a scrambled id is kept.
 */
export type Publisher = { id: string; name: string; type: string; public: boolean };

export type RawComment = {
  /** Platform account id. Scrambled before storage; never stored as given. */
  authorId: string;
  text: string;
  publishedAt: string;
  likes?: number;
};

export type RawItem = {
  platform: "youtube" | "news";
  kind: "video" | "news";
  url: string;
  author: Publisher;
  title: string;
  /** Body text (article) or description (video). */
  text: string;
  publishedAt: string;
  reactions?: number;
  views?: number;
  /** How many comments the platform lists, read or not. */
  commentsListed?: number;
  comments: RawComment[];
  /** People whose names (or official channel) matched. The labeller confirms them. */
  matched: string[];
};

// ───────────── Queue (what is stored while waiting for labels) ─────────────

/** A comment with its author already scrambled (accountKey). */
export type QueuedComment = { authorKey: string; text: string; publishedAt: string; likes?: number };

/** A RawItem made safe to store: scrambled author key, name only for public publishers. */
export type QueuedItem = Omit<RawItem, "author" | "comments"> & {
  author: { key: string; name: string | null; type: string; public: boolean };
  comments: QueuedComment[];
};

export type Source = {
  name: string;
  /** Returns null when the source is not configured (for example no API key). */
  collect(ctx: CollectContext): Promise<RawItem[] | null>;
};

export type CollectContext = {
  people: Person[];
  since: Date;
  /** Official YouTube channels of tracked people (channel table). */
  youtubeChannels: { personId: string; channelId: string }[];
  /** Already-stored YouTube videos whose comments should be read again. */
  recentVideoUrls: string[];
  log: (msg: string) => void;
  /** Records a problem that did not stop the run (one feed down, comments disabled...). */
  warn: (msg: string) => void;
};
