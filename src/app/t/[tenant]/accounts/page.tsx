import { requireTenant } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import {
  getAccountsToWatch,
  getAlignment,
  getCommentOverview,
  getComparison,
  getCopiedTexts,
  getLabelsByPlatform,
  getNamedSources,
  getSignDistribution,
  SEVERAL_SIGNS,
  STORY_DAYS,
  type WatchedAccount,
} from "@/lib/queries";
import { fmt, pct, ToneMini } from "@/components/charts";

export const dynamic = "force-dynamic";

const TZ = "Asia/Ulaanbaatar";
const when = (d: Date) =>
  new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: TZ });

const signNames: [keyof WatchedAccount, string][] = [
  ["repeats_own_text", "repeats its own text"],
  ["shares_copied_text", "same text as other accounts"],
  ["posts_in_bursts", "posts in bursts"],
  ["always_one_side", "always one side"],
  ["joined_recently", "joined in the last year"],
  ["very_high_volume", "over 50 posts a day"],
  ["very_few_followers", "under 50 followers"],
];

const labels: [string, string][] = [
  ["specific_criticism", "Specific criticism"],
  ["general_criticism", "General criticism"],
  ["specific_support", "Specific support"],
  ["general_support", "General support"],
  ["share", "Shares"],
  ["unclear", "Unclear"],
];

export default async function Accounts({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const { tenant } = await requireTenant(slug);

  const data = await withTenant(tenant.id, async (q) => {
    const people = await getComparison(q);
    const subject = people.find((p) => p.role === "subject");
    if (!subject) return null;
    const opponents = people.filter((p) => p.id !== subject.id);
    return {
      subject,
      opponents,
      overview: await getCommentOverview(q, subject.id),
      byPlatform: await getLabelsByPlatform(q, subject.id),
      buckets: await getSignDistribution(q, subject.id),
      watch: await getAccountsToWatch(q, subject.id),
      copied: await getCopiedTexts(q, subject.id),
      alignment: await getAlignment(q, subject.id, opponents.map((p) => p.id)),
      named: await getNamedSources(q, subject.id),
    };
  });

  if (!data) {
    return (
      <>
        <h1>No candidate set</h1>
        <p className="lede">Mark one tracked person as this campaign's own candidate to see who is writing about them.</p>
      </>
    );
  }

  const { subject, opponents, overview, byPlatform, buckets, watch, copied, alignment, named } = data;
  const totalAccounts = buckets.reduce((n, b) => n + b.accounts, 0);
  const flaggedAccounts = buckets.filter((b) => b.signs >= SEVERAL_SIGNS).reduce((n, b) => n + b.accounts, 0);
  const maxBucket = Math.max(1, ...buckets.map((b) => b.accounts));
  const platforms = [...new Set(byPlatform.map((r) => r.platform))].sort();
  const cell = (platform: string, label: string) => byPlatform.find((r) => r.platform === platform && r.label === label)?.n ?? 0;
  const platformTotal = (platform: string) => byPlatform.filter((r) => r.platform === platform).reduce((n, r) => n + r.n, 0);
  const allComments = byPlatform.reduce((n, r) => n + r.n, 0);
  const checkable = byPlatform.filter((r) => r.label.startsWith("specific")).reduce((n, r) => n + r.n, 0);

  return (
    <>
      <p className="eyebrow">Last {STORY_DAYS} days · our candidate</p>
      <h1>Who is writing about {subject.nameEn}?</h1>
      <p className="lede">
        {fmt(overview.read)} comments were read, from {fmt(overview.accounts)} accounts. {fmt(flaggedAccounts)} of{" "}
        {fmt(totalAccounts)} ordinary accounts show {SEVERAL_SIGNS} or more warning signs, and they wrote{" "}
        {overview.read ? pct(overview.fromFlagged / overview.read) : "0%"} of the comments.
      </p>

      <div className="grid tiles">
        <div className="card">
          <span className="eyebrow">Comments read</span>
          <div className="big">{fmt(overview.read)}</div>
          <div className="sub">of {fmt(overview.listed)} listed ({overview.listed ? pct(overview.read / overview.listed) : "–"})</div>
        </div>
        <div className="card">
          <span className="eyebrow">Accounts</span>
          <div className="big">{fmt(overview.accounts)}</div>
          <div className="sub">wrote at least one comment</div>
        </div>
        <div className="card">
          <span className="eyebrow">{SEVERAL_SIGNS}+ warning signs</span>
          <div className="big">{fmt(flaggedAccounts)}</div>
          <div className="sub">accounts, {totalAccounts ? pct(flaggedAccounts / totalAccounts) : "–"} of all</div>
        </div>
        <div className="card">
          <span className="eyebrow">Copied texts</span>
          <div className="big">{fmt(copied.length)}</div>
          <div className="sub">same text from 3+ accounts</div>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <h2>What the comments do</h2>
          <span className="eyebrow">every comment read, by platform</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Platform</th>
                {labels.map(([, name]) => <th className="r" key={name}>{name}</th>)}
                <th className="r">All</th>
              </tr>
            </thead>
            <tbody>
              {platforms.map((p) => (
                <tr key={p}>
                  <td><strong>{p}</strong></td>
                  {labels.map(([key]) => <td className="r num" key={key}>{fmt(cell(p, key))}</td>)}
                  <td className="r num"><strong>{fmt(platformTotal(p))}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="reading">
          {allComments ? pct(checkable / allComments) : "0%"} of comments make a point that can be checked ("specific").
          The labels measure effort and sourcing, not truth: a specific comment can be wrong and a general one right.
        </p>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Warning signs per account</h2>
          <span className="eyebrow">ordinary accounts only</span>
        </div>
        <div className="card">
          {buckets.map((b) => (
            <div className="sign-row" key={b.signs}>
              <span>{b.signs === 3 ? "3 or more" : b.signs === 0 ? "No signs" : `${b.signs} sign${b.signs > 1 ? "s" : ""}`}</span>
              <div className="rank-track">
                <div className={`rank-fill ${b.signs >= SEVERAL_SIGNS ? "hot" : ""}`} style={{ width: `${(b.accounts / maxBucket) * 100}%` }} />
              </div>
              <span className="num">{fmt(b.accounts)} accounts · {fmt(b.acts)} items</span>
            </div>
          ))}
        </div>
        <p className="reading">
          Seven signs are checked: repeating its own text, sharing a text with other accounts, posting in bursts, always
          taking one side, joining in the last year, very high posting volume, and very few followers. The last three
          need a public profile, which Facebook rarely shows.
        </p>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Accounts worth a closer look</h2>
          <span className="eyebrow">{SEVERAL_SIGNS}+ signs · shown by tag, not name</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Account</th><th className="r">Items</th><th>Tone</th><th className="r">Stories</th><th>Signs</th><th>Joined</th><th className="r">Followers</th></tr>
            </thead>
            <tbody>
              {watch.length === 0 && <tr><td colSpan={7} className="sub">No account shows several signs.</td></tr>}
              {watch.map((a) => (
                <tr key={a.id}>
                  <td><span className="num">#{a.tag}</span><div className="sub">{a.platform}</div></td>
                  <td className="r num">{a.total}</td>
                  <td>
                    <ToneMini positive={a.positive} neutral={a.total - a.positive - a.negative} negative={a.negative} />
                    <div className="tile-counts num"><span className="p">+{a.positive}</span><span className="n">−{a.negative}</span></div>
                  </td>
                  <td className="r num">{a.stories}</td>
                  <td>
                    <div className="sign-list">
                      {signNames.filter(([key]) => a[key]).map(([key, name]) => <span className="tag warn" key={key}>{name}</span>)}
                    </div>
                  </td>
                  <td className="num">{a.joined_at ? new Date(a.joined_at).toLocaleDateString("en-GB", { month: "short", year: "numeric" }) : "not shown"}</td>
                  <td className="r num">{a.followers === null ? "–" : fmt(a.followers)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Same text from several accounts</h2>
          <span className="eyebrow">3+ accounts · short lines are ignored</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Text</th><th className="r">Accounts</th><th className="r">Times</th><th>First to last</th><th>Story</th></tr></thead>
            <tbody>
              {copied.length === 0 && <tr><td colSpan={5} className="sub">No copied text found.</td></tr>}
              {copied.map((c, i) => (
                <tr key={i}>
                  <td className="sample">"{c.sample && c.sample.length > 140 ? `${c.sample.slice(0, 140)}…` : c.sample}"</td>
                  <td className="r num">{c.accounts}</td>
                  <td className="r num">{c.acts}</td>
                  <td className="num">{when(c.first_at)} → {when(c.last_at)}</td>
                  <td>{c.story ?? "Not grouped"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="reading">Copied text shows that accounts drew on one source. It does not show who wrote it.</p>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Accounts that take sides</h2>
          <span className="eyebrow">across everyone tracked</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Other person</th>
                <th className="r">Against {subject.nameEn}, for them</th>
                <th className="r">For {subject.nameEn}, against them</th>
              </tr>
            </thead>
            <tbody>
              {opponents.map((o) => {
                const row = alignment.find((r) => r.person_id === o.id);
                return (
                  <tr key={o.id}>
                    <td><strong>{o.nameEn}</strong></td>
                    <td className="r num">{row?.against_us_for_them ?? 0}</td>
                    <td className="r num">{row?.for_us_against_them ?? 0}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="reading">
          Counted only when one account wrote three or more times about each person, with at least 80% pointing one way.
          This shows which side an account lines up with. Supporters of one candidate often criticise another on their
          own, so it is not evidence that anyone directs them.
        </p>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Named sources</h2>
          <span className="eyebrow">outlets, pages and public figures</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Source</th><th>Type</th><th className="r">Items</th><th>Tone</th></tr></thead>
            <tbody>
              {named.length === 0 && <tr><td colSpan={4} className="sub">No named source yet.</td></tr>}
              {named.map((n) => (
                <tr key={n.display_name}>
                  <td><strong>{n.display_name}</strong></td>
                  <td>{n.account_type ?? "–"}</td>
                  <td className="r num">{n.total}</td>
                  <td>
                    <ToneMini positive={n.positive} neutral={n.neutral} negative={n.negative} />
                    <div className="tile-counts num"><span className="p">+{n.positive}</span><span className="n">−{n.negative}</span></div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <div className="notice">
          <strong>What this can and cannot show.</strong> These are warning signs in public behaviour. They cannot show
          who runs an account, whether it is paid, or whether accounts act together. Ordinary angry people show many of
          the same signs. Private accounts appear only as a tag; no name is stored.
        </div>
      </section>
    </>
  );
}
