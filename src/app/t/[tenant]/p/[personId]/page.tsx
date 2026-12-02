import Link from "next/link";
import { notFound } from "next/navigation";
import { requireTenant } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import {
  getAdvice,
  getComparison,
  getHistory,
  getRecentItems,
  getRumours,
  getTopics,
  WINDOW_DAYS,
  type RumourRow,
} from "@/lib/queries";
import { fmt, HistoryChart, pct, signedPct, ToneBars } from "@/components/charts";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const statusLabel: Record<RumourRow["status"], string> = {
  unverified: "Unverified",
  confirmed_true: "Confirmed true",
  confirmed_false: "Rated false",
  misleading: "Misleading",
};

const day = (d: Date | null) =>
  d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "–";

export default async function Profile({ params }: { params: Promise<{ tenant: string; personId: string }> }) {
  const { tenant: slug, personId } = await params;
  const { tenant } = await requireTenant(slug);
  if (!UUID.test(personId)) notFound();
  const base = `/t/${tenant.slug}`;

  const data = await withTenant(tenant.id, async (q) => {
    const people = await getComparison(q);
    const person = people.find((p) => p.id === personId);
    if (!person) return null; // not tracked by this tenant
    const subject = people.find((p) => p.role === "subject");
    const shown = person.role === "subject" || !subject ? [person] : [subject, person];
    const isSubject = person.role === "subject";
    return {
      people,
      person,
      shown,
      history: await getHistory(q, shown.map((p) => p.id)),
      topics: await getTopics(q, person.id),
      items: await getRecentItems(q, person.id),
      // The deep work exists only for the tenant's own candidate.
      rumours: isSubject ? await getRumours(q, person.id) : [],
      advice: isSubject ? await getAdvice(q, person.id) : [],
    };
  });
  if (!data) notFound();

  const { people, person, shown, history, topics, items, rumours, advice } = data;
  const rank = people.indexOf(person) + 1;
  const isSubject = person.role === "subject";
  const median = [...people].map((p) => p.talking).sort((a, b) => a - b)[Math.floor(people.length / 2)];

  return (
    <>
      <Link href={base} className="back">← All people</Link>
      <p className="eyebrow" style={{ marginTop: 14 }}>
        Rank {rank} / {people.length} · {person.party ?? "No party"} ·{" "}
        {isSubject ? "our candidate" : "opponent"}
      </p>
      <h1>{person.nameEn}</h1>
      <p className="sub">{person.nameMn}</p>
      <p className="lede">
        In the last {WINDOW_DAYS} days {fmt(person.mentions)} items mention {person.nameEn}
        {person.mentions
          ? `: ${pct(person.positive / person.mentions)} positive, ${pct(person.neutral / person.mentions)} neutral and ${pct(person.negative / person.mentions)} negative.`
          : "."}{" "}
        {fmt(person.talking)} people are talking now, against a median of {fmt(median)} across everyone tracked.
      </p>

      <div className="grid tiles">
        <div className="card"><span className="eyebrow">Talking now</span><div className="big">{fmt(person.talking)}</div><div className="sub">{signedPct(person.trend)} in {WINDOW_DAYS} days</div></div>
        <div className="card"><span className="eyebrow">Followers</span><div className="big">{fmt(person.followers)}</div><div className="sub">all tracked pages</div></div>
        <div className="card"><span className="eyebrow">Net sentiment</span><div className="big">{signedPct(person.net)}</div><div className="sub">positive minus negative</div></div>
        <div className="card"><span className="eyebrow">Share of voice</span><div className="big">{pct(person.voice)}</div><div className="sub">of all tracked items</div></div>
      </div>

      <section className="section">
        <div className="section-head">
          <h2>History</h2>
          <span className="eyebrow">{shown.length > 1 ? "against our candidate" : "people talking, twice a day"}</span>
        </div>
        <div className="card chart-scroll"><HistoryChart people={shown} points={history} /></div>
      </section>

      <div className="grid two section">
        <section>
          <div className="section-head"><h2>Tone</h2></div>
          <div className="card"><ToneBars people={[person]} /></div>
        </section>
        <section>
          <div className="section-head"><h2>What people talk about</h2></div>
          <div className="table-wrap">
            <table className="compact">
              <thead><tr><th>Topic</th><th className="r">Items</th><th className="r">Pos</th><th className="r">Neg</th></tr></thead>
              <tbody>
                {topics.length === 0 && <tr><td colSpan={4} className="sub">No items in this period.</td></tr>}
                {topics.map((t) => (
                  <tr key={t.topic}>
                    <td>{t.topic}</td>
                    <td className="r num">{t.total}</td>
                    <td className="r num">{pct(t.positive / t.total)}</td>
                    <td className="r num">{pct(t.negative / t.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section className="section">
        <div className="section-head"><h2>Latest items</h2><span className="eyebrow">newest first</span></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>What</th><th>Tone</th><th>Source</th><th className="r">Reactions</th></tr></thead>
            <tbody>
              {items.length === 0 && <tr><td colSpan={5} className="sub">Nothing collected yet.</td></tr>}
              {items.map((it) => (
                <tr key={it.id}>
                  <td className="num" style={{ whiteSpace: "nowrap" }}>{day(it.published_at)}</td>
                  <td>{it.summary_en ?? "–"}</td>
                  <td><span className={`tag ${it.sentiment.slice(0, 3)}`}>{it.sentiment}</span></td>
                  <td>{it.url ? <a href={it.url} target="_blank" rel="noreferrer">{it.author_label}</a> : it.author_label}<div className="sub">{it.platform}</div></td>
                  <td className="r num">{it.reactions === null ? "–" : fmt(it.reactions)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {isSubject ? (
        <>
          <section className="section">
            <div className="section-head"><h2>Rumour register</h2><span className="eyebrow">private to this workspace</span></div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>First seen</th><th>Claim</th><th>Status</th><th>Risk</th><th>Coordination signs</th></tr></thead>
                <tbody>
                  {rumours.length === 0 && <tr><td colSpan={5} className="sub">No rumours logged.</td></tr>}
                  {rumours.map((r) => (
                    <tr key={r.id}>
                      <td className="num" style={{ whiteSpace: "nowrap" }}>{day(r.first_seen_at)}</td>
                      <td>{r.claim}{r.evidence && <div className="sub">{r.evidence}</div>}</td>
                      <td><span className={`tag ${r.status === "unverified" ? "warn" : ""}`}>{statusLabel[r.status]}</span></td>
                      <td><span className="tag">{r.risk}</span></td>
                      <td><span className="tag">{r.coordination}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="reading">
              "First seen" is the earliest item found, not a proven origin. Coordination is a rating of visible signs. It
              does not show who, if anyone, is behind a claim.
            </p>
          </section>

          <section className="section">
            <div className="section-head"><h2>Advice</h2><span className="eyebrow">private to this workspace</span></div>
            <div className="grid two">
              {advice.length === 0 && <p className="sub">No advice written yet.</p>}
              {advice.map((a) => (
                <div className="card" key={a.id}>
                  <h3 style={{ fontSize: 15 }}>{a.title}</h3>
                  <p style={{ marginTop: 6 }}>{a.body}</p>
                  {a.measure && <p className="sub" style={{ marginTop: 8 }}>Measure: {a.measure}</p>}
                </div>
              ))}
            </div>
          </section>
        </>
      ) : (
        <section className="section">
          <div className="notice">
            <strong>Public comparison only.</strong> For opponents this workspace shows volume, tone and share of voice
            from public sources. The rumour register, account checks and advice are kept for your own candidate.
          </div>
        </section>
      )}
    </>
  );
}
