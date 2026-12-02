import Link from "next/link";
import { requireTenant } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { getComparison, getHistory, WINDOW_DAYS, type PersonStats } from "@/lib/queries";
import { fmt, HistoryChart, pct, RankBars, signedPct, ToneBars } from "@/components/charts";

export const dynamic = "force-dynamic";

function Leader({ label, person, value, note, base }: { label: string; person?: PersonStats; value: string; note: string; base: string }) {
  if (!person) return null;
  return (
    <Link href={`${base}/p/${person.id}`} className="card leader">
      <span className="eyebrow">{label}</span>
      <div className="who">{person.nameEn}</div>
      <div className="big">{value}</div>
      <div className="sub">{note}</div>
    </Link>
  );
}

export default async function Dashboard({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const { tenant } = await requireTenant(slug);
  const base = `/t/${tenant.slug}`;

  const { people, history } = await withTenant(tenant.id, async (q) => {
    const people = await getComparison(q);
    const history = await getHistory(q, people.map((p) => p.id));
    return { people, history };
  });

  if (people.length === 0) {
    return (
      <>
        <h1>No one is tracked yet</h1>
        <p className="lede">Add this campaign's candidate and opponents to start collecting.</p>
      </>
    );
  }

  const subject = people.find((p) => p.role === "subject");
  const withMentions = people.filter((p) => p.net !== null);
  const byNet = [...withMentions].sort((a, b) => b.net! - a.net!);
  const rising = [...people].filter((p) => p.trend !== null).sort((a, b) => b.trend! - a.trend!)[0];
  const top = people[0];
  const subjectRank = subject ? people.indexOf(subject) + 1 : null;

  return (
    <>
      <p className="eyebrow">Last {WINDOW_DAYS} days · {people.length} people tracked</p>
      <h1>Who is being talked about, and how?</h1>
      <p className="lede">
        {subject && subjectRank
          ? `${subject.nameEn} ranks ${subjectRank} of ${people.length} by people talking, with ${
              subject.mentions ? pct(subject.negative / subject.mentions) : "no"
            } negative items and ${pct(subject.voice)} share of voice.`
          : "No candidate is set as this campaign's own yet."}
      </p>

      <div className="grid cards">
        <Leader base={base} label="Most talked about" person={top} value={fmt(top.talking)} note="people talking now" />
        <Leader base={base} label="Most positive" person={byNet[0]} value={signedPct(byNet[0]?.net ?? null)} note="net sentiment" />
        <Leader base={base} label="Most negative" person={byNet[byNet.length - 1]} value={signedPct(byNet[byNet.length - 1]?.net ?? null)} note="net sentiment" />
        <Leader base={base} label="Fastest rising" person={rising} value={signedPct(rising?.trend ?? null)} note={`people talking, ${WINDOW_DAYS} days`} />
      </div>

      <section className="section">
        <div className="section-head">
          <h2>People talking now</h2>
          <span className="eyebrow">latest snapshot</span>
        </div>
        <div className="card">
          <RankBars people={people} />
        </div>
        <p className="reading">
          {top.nameEn} leads with {fmt(top.talking)}.
          {subject && subject.id !== top.id ? ` ${subject.nameEn} is at ${fmt(subject.talking)}, ${pct(subject.talking / top.talking)} of the leader.` : ""}
        </p>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>History</h2>
          <span className="eyebrow">people talking, twice a day</span>
        </div>
        <div className="card chart-scroll">
          <HistoryChart people={people} points={history} />
        </div>
        {rising && (
          <p className="reading">
            Biggest mover: {rising.nameEn}, {signedPct(rising.trend)} over the period.
          </p>
        )}
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Tone toward each person</h2>
          <span className="eyebrow">share of items</span>
        </div>
        <div className="card">
          <ToneBars people={people} />
        </div>
        <p className="reading">
          Tone is judged toward the person named, per item. Comments come from people who chose to engage, so these
          shares describe what is visible, not what the public thinks.
        </p>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Ranking</h2>
          <span className="eyebrow">by people talking</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Person</th>
                <th>Party</th>
                <th className="r">Talking</th>
                <th className="r">Followers</th>
                <th className="r">Items</th>
                <th className="r">Pos</th>
                <th className="r">Neu</th>
                <th className="r">Neg</th>
                <th className="r">Net</th>
                <th className="r">Voice</th>
                <th className="r">Trend</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p, i) => (
                <tr key={p.id} className={p.role === "subject" ? "is-subject" : undefined}>
                  <td className="num">{String(i + 1).padStart(2, "0")}</td>
                  <td>
                    <Link href={`${base}/p/${p.id}`}><strong>{p.nameEn}</strong></Link>{" "}
                    {p.role === "subject" && <span className="tag subject">ours</span>}
                    <div className="sub">{p.nameMn}</div>
                  </td>
                  <td>{p.party ?? "–"}</td>
                  <td className="r num">{fmt(p.talking)}</td>
                  <td className="r num">{fmt(p.followers)}</td>
                  <td className="r num">{fmt(p.mentions)}</td>
                  <td className="r num">{p.mentions ? pct(p.positive / p.mentions) : "–"}</td>
                  <td className="r num">{p.mentions ? pct(p.neutral / p.mentions) : "–"}</td>
                  <td className="r num">{p.mentions ? pct(p.negative / p.mentions) : "–"}</td>
                  <td className="r num">{signedPct(p.net)}</td>
                  <td className="r num">{pct(p.voice)}</td>
                  <td className="r num">{signedPct(p.trend)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="reading">
          Counts are what the collectors found, so each is a minimum. Net = (positive − negative) ÷ items. Voice = this
          person's share of all tracked items.
        </p>
      </section>
    </>
  );
}
