import { nameMatcher } from "../match";
import type { RawItem, Source } from "../types";

// News sites read through their RSS feeds. A feed only holds the latest items
// (ikon.mn: 30, about a day), so the run must happen several times a day.
// Sites without a feed need their own reader; add one here when needed.

const DEFAULT_FEEDS = ["https://ikon.mn/rss"];

export function newsFeeds(): string[] {
  const env = process.env.NEWS_FEEDS?.split(",").map((s) => s.trim()).filter(Boolean);
  return env?.length ? env : DEFAULT_FEEDS;
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", laquo: "«", raquo: "»",
  ndash: "–", mdash: "—", hellip: "…",
};

export function decodeEntities(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[e.toLowerCase()] ?? whole;
  });
}

const unwrap = (s: string) => s.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1");

/** HTML fragment to plain text, keeping paragraph breaks. */
export function htmlToText(html: string) {
  return decodeEntities(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<\/(p|div|h\d|li)>|<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t ]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

export type FeedEntry = { title: string; link: string; text: string; publishedAt: string };

/** Minimal RSS 2.0 reader: title, link, description (or content:encoded) and pubDate. */
export function parseRss(xml: string): { channel: string; entries: FeedEntry[] } {
  const tag = (block: string, name: string) => {
    const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
    return m ? unwrap(m[1]).trim() : "";
  };
  const head = xml.split(/<item[\s>]/i)[0];
  const entries: FeedEntry[] = [];
  for (const m of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const block = m[1];
    const date = Date.parse(tag(block, "pubDate") || tag(block, "dc:date"));
    const link = decodeEntities(tag(block, "link") || tag(block, "guid"));
    if (!link || Number.isNaN(date)) continue;
    entries.push({
      title: htmlToText(tag(block, "title")),
      link,
      text: htmlToText(tag(block, "content:encoded") || tag(block, "description")),
      publishedAt: new Date(date).toISOString(),
    });
  }
  return { channel: htmlToText(tag(head, "title")), entries };
}

export const newsSource: Source = {
  name: "news",
  async collect({ people, since, log, warn }) {
    const match = nameMatcher(people);
    const out: RawItem[] = [];
    for (const feed of newsFeeds()) {
      let entries: FeedEntry[];
      try {
        const res = await fetch(feed, {
          headers: { "user-agent": "campaign-listening/0.1" },
          cache: "no-store",
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        entries = parseRss(await res.text()).entries;
      } catch (err) {
        warn(`news feed ${feed}: ${(err as Error).message}`);
        continue;
      }
      const host = new URL(feed).hostname.replace(/^www\./, "");
      let kept = 0;
      for (const e of entries) {
        if (Date.parse(e.publishedAt) < since.getTime()) continue;
        const matched = match(`${e.title}\n${e.text}`);
        if (!matched.length) continue;
        kept++;
        out.push({
          platform: "news",
          kind: "news",
          url: e.link,
          author: { id: host, name: host, type: "media outlet", public: true },
          title: e.title,
          text: e.text,
          publishedAt: e.publishedAt,
          comments: [],
          matched,
        });
      }
      log(`news ${host}: ${entries.length} in feed, ${kept} new and naming a tracked person`);
    }
    return out;
  },
};
