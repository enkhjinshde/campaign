import Link from "next/link";
import { requireTenant } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import {
  getCommentOverview,
  getComparison,
  getKindTotals,
  getRumourStarts,
  getStories,
  getStoryComments,
  getStoryItems,
  getUngroupedCount,
  SEVERAL_SIGNS,
  STORY_DAYS,
  type Kind,
  type RumourRow,
  type StoryRow,
} from "@/lib/queries";
import { fmt, pct, ToneMini } from "@/components/charts";

export const dynamic = "force-dynamic";

const TZ = "Asia/Ulaanbaatar";
const DAY_MS = 24 * 3600 * 1000;
const dayKey = (d: Date | number) => new Date(d).toLocaleDateString("en-CA", { timeZone: TZ });
const dayLabel = (d: Date | number) =>
  new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: TZ });

const statusLabel: Record<RumourRow["status"], string> = {
  unverified: "Unverified",
  confirmed_true: "Confirmed",
  confirmed_false: "Rated false",
  misleading: "Misleading",
};

const kindLabels: [keyof Pick<StoryRow, Kind>, string, string][] = [
  ["news", "news", "news"],
  ["blog", "blog", "blogs"],
  ["post", "post", "posts"],
  ["tweet", "tweet", "tweets"],
  ["video", "video", "videos"],
];

function Tile({ label, total, positive, negative, note }: { label: string; total: number; positive: number; negative: number; note: string }) {
  return (
    <div className="card">
      <span className="eyebrow">{label}</span>
      <div className="big">{fmt(total)}</div>
      <ToneMini positive={positive} neutral={total - positive - negative} negative={negative} />
      <div className="tile-counts">
        <span><span className="p">{fmt(positive)}</span> positive</span>
        <span><span className="n">{fmt(negative)}</span> negative</span>
      </div>
      <div className="sub">{note}</div>
    </div>
  );
}

export default async function Stories({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const { tenant } = await requireTenant(slug);

  const data = await withTenant(tenant.id, async (q) => {
    const people = await getComparison(q);
    const subject = people.find((p) => p.role === "subject");
    if (!subject) return null;
    return {
      people,
      subject,
      kinds: await getKindTotals(q, subject.id),
      stories: await getStories(q, subject.id),
      items: await getStoryItems(q, subject.id),
      starts: await getRumourStarts(q, people.map((p) => p.id)),
      comments: await getCommentOverview(q, subject.id),
      storyComments: await getStoryComments(q, subject.id),
      ungrouped: await getUngroupedCount(q, subject.id),
    };
  });

  if (!data) {
    return (
      <>
        <h1>No candidate set</h1>
        <p className="lede">Mark one tracked person as this campaign's own candidate to see their stories.</p>
      </>
    );
  }

  const { people, subject, kinds, stories, items, starts, comments, storyComments, ungrouped } = data;
  const kind = (k: Kind) => kinds.find((r) => r.kind === k) ?? { total: 0, positive: 0, negative: 0 };
  const posts = { total: kind("post").total + kind("video").total, positive: kind("post").positive + kind("video").positive, negative: kind("post").negative + kind("video").negative };
  const rumours = stories.filter((s) => s.is_rumour);
  const others = stories.filter((s) => !s.is_rumour);
  const sum = (list: StoryRow[], key: "items" | "positive" | "negative") => list.reduce((n, s) => n + s[key], 0);
  const totalItems = kinds.reduce((n, k) => n + k.total, 0);

  // Day columns, oldest first, in Ulaanbaatar time.
  const now = Date.now();
  const days = Array.from({ length: STORY_DAYS }, (_, i) => now - (STORY_DAYS - 1 - i) * DAY_MS);
  const ordered = [subject, ...people.filter((p) => p.id !== subject.id)];
  const startsOf = (personId: string) => starts.filter((s) => s.person_id === personId);

  // How many of the subject's rumours began within a day of a new rumour about someone else.
  const otherStarts = starts.filter((s) => s.person_id !== subject.id);
  const subjectStarts = startsOf(subject.id);
  const near = subjectStarts.filter((mine) =>
    otherStarts.some((o) => Math.abs(new Date(o.first_seen_at).getTime() - new Date(mine.first_seen_at).getTime()) <= DAY_MS),
  ).length;
  const quiet = ordered.slice(1).filter((p) => startsOf(p.id).length === 0);

  return (
    <>
      <p className="eyebrow">Last {STORY_DAYS} days · our candidate</p>
      <h1>What is being said about {subject.nameEn}?</h1>
      <p className="lede">
        {fmt(totalItems)} items fall into {stories.length} stories. {rumours.length} of them{" "}
        {rumours.length === 1 ? "is a rumour" : "are rumours"}, carrying {fmt(sum(rumours, "items"))} items, of which{" "}
        {fmt(sum(rumours, "negative"))} are negative.
      </p>

      {ungrouped > 0 && (
        <div className="notice" style={{ marginTop: 16 }}>
          <strong>{fmt(ungrouped)} items are not grouped yet.</strong> They are counted in the tiles and will be filed
          under a story by the next analysis run.
        </div>
      )}

      <div className="grid tiles">
        <Tile label="Rumours" total={sum(rumours, "items")} positive={sum(rumours, "positive")} negative={sum(rumours, "negative")} note={`items in ${rumours.length} rumours`} />
        <Tile label="News" {...kind("news")} note="articles on news sites" />
        <Tile label="Blogs" {...kind("blog")} note="blog and opinion pieces" />
        <Tile label="Posts" {...posts} note="Facebook posts and videos" />
        <Tile label="Tweets" {...kind("tweet")} note="posts on X" />
        <Tile label="Comments" total={comments.read} positive={comments.positive} negative={comments.negative} note={`read, of ${fmt(comments.listed)} listed`} />
      </div>

      {[
        { title: "Rumours", note: "claims going around, grouped by title", list: rumours, rumour: true },
        { title: "Other stories", note: "news and activity, grouped by title", list: others, rumour: false },
      ].map((group) => (
        <section className="section" key={group.title}>
          <div className="section-head">
            <h2>{group.title}</h2>
            <span className="eyebrow">{group.note}</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Story</th>
                  <th>Status</th>
                  <th className="r">Items</th>
                  <th>Tone</th>
                  <th>First seen</th>
                  <th className="r">Reactions</th>
                  {group.rumour && <th>Our assessment</th>}
                </tr>
              </thead>
              <tbody>
                {group.list.length === 0 && (
                  <tr><td colSpan={group.rumour ? 7 : 6} className="sub">None in this period.</td></tr>
                )}
                {group.list.map((s) => {
                  const mix = kindLabels.filter(([key]) => s[key] > 0).map(([key, one, many]) => `${s[key]} ${s[key] === 1 ? one : many}`).join(" · ");
                  const top = items.filter((it) => it.story_id === s.id);
                  const sc = storyComments.find((c) => c.story_id === s.id);
                  return (
                    <tr key={s.id}>
                      <td>
                        <strong>{s.title_en}</strong>
                        <div className="sub">{mix}</div>
                        {sc && sc.listed > 0 && (
                          <div className="sub">
                            {fmt(sc.read)} of {fmt(sc.listed)} comments read
                            {sc.read > 0 && ` · ${pct(sc.flagged / sc.read)} from accounts with ${SEVERAL_SIGNS}+ warning signs`}
                          </div>
                        )}
                        {top.length > 0 && (
                          <details className="items">
                            <summary>Top {top.length} items</summary>
                            <ul>
                              {top.map((it) => (
                                <li key={it.id}>
                                  <span className={`tag ${it.sentiment.slice(0, 3)}`}>{it.sentiment}</span>{" "}
                                  {it.url ? <a href={it.url} target="_blank" rel="noreferrer">{it.author_label}</a> : it.author_label}
                                  {" · "}{it.kind}{" · "}{dayLabel(it.published_at)}
                                  {it.reactions !== null && ` · ${fmt(it.reactions)} reactions`}
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </td>
                      <td><span className={`tag ${s.status === "unverified" ? "warn" : ""}`}>{statusLabel[s.status]}</span></td>
                      <td className="r num">{fmt(s.items)}</td>
                      <td>
                        <ToneMini positive={s.positive} neutral={s.neutral} negative={s.negative} />
                        <div className="tile-counts num">
                          <span className="p">+{s.positive}</span>
                          <span className="n">−{s.negative}</span>
                        </div>
                      </td>
                      <td className="num" style={{ whiteSpace: "nowrap" }}>{dayLabel(s.first_seen_at)}</td>
                      <td className="r num">{fmt(s.reactions)}</td>
                      {group.rumour && (
                        <td>
                          {s.risk ? (
                            <>
                              <span className="tag">risk {s.risk}</span>{" "}
                              <span className="tag">coordination {s.coordination}</span>
                            </>
                          ) : (
                            <span className="sub">Not assessed</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      <p className="reading">
        A rumour stays "unverified" until a court, agency or fact-checker record says otherwise. "First seen" is the
        earliest item found, so it may not be the origin.
      </p>

      <section className="section">
        <div className="section-head">
          <h2>New rumours, same days</h2>
          <span className="eyebrow">everyone tracked · one dot = one rumour starting</span>
        </div>
        <div className="table-wrap">
          <table className="daygrid">
            <thead>
              <tr>
                <th>Person</th>
                {days.map((d) => <th key={d}>{new Date(d).toLocaleDateString("en-GB", { day: "numeric", timeZone: TZ })}</th>)}
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((p) => {
                const mine = startsOf(p.id);
                return (
                  <tr key={p.id} className={p.id === subject.id ? "is-subject" : undefined}>
                    <td>
                      <Link href={`/t/${tenant.slug}/p/${p.id}`}><strong>{p.nameEn}</strong></Link>
                    </td>
                    {days.map((d) => {
                      const hits = mine.filter((s) => dayKey(s.first_seen_at) === dayKey(d));
                      return (
                        <td key={d} title={hits.map((h) => h.title_en).join("; ") || undefined}>
                          {hits.length ? <span className="dots" aria-label={`${hits.length} new`}>{"●".repeat(hits.length)}</span> : <span className="empty">·</span>}
                        </td>
                      );
                    })}
                    <td className="num">{mine.length}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="reading">
          {subjectStarts.length} new {subjectStarts.length === 1 ? "rumour" : "rumours"} about {subject.nameEn} in{" "}
          {STORY_DAYS} days; {near} began within a day of a new rumour about someone else.
          {quiet.length > 0 && ` No new rumour was found about ${quiet.map((p) => p.nameEn).join(", ")}.`}
        </p>

        <div className="grid two" style={{ marginTop: 14 }}>
          {ordered.map((p) => (
            <div className="card" key={p.id}>
              <span className="eyebrow">{p.id === subject.id ? "our candidate" : "opponent"}</span>
              <h3 style={{ fontSize: 15, marginTop: 4 }}>{p.nameEn}</h3>
              {startsOf(p.id).length === 0 ? (
                <p className="sub" style={{ marginTop: 6 }}>No new rumour found.</p>
              ) : (
                <ul className="plain-list">
                  {startsOf(p.id).map((s) => (
                    <li key={s.id}>
                      <span className="num">{dayLabel(s.first_seen_at)}</span> · {s.title_en}{" "}
                      <span className={`tag ${s.status === "unverified" ? "warn" : ""}`}>{statusLabel[s.status]}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>

        <div className="notice" style={{ marginTop: 14 }}>
          <strong>How to read this.</strong> Rumours starting on the same days, or one person staying quiet while
          another is hit, is a reason to look closer. It does not show who ordered or paid for anything. That needs a
          record: an ad library entry, page ownership, an admitted link or credible reporting.
        </div>
      </section>
    </>
  );
}
