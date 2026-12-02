import type { HistoryPoint, PersonStats } from "@/lib/queries";

export const fmt = (n: number) => new Intl.NumberFormat("en-US").format(n);
export const pct = (n: number) => `${Math.round(n * 100)}%`;
export const signedPct = (n: number | null) => (n === null ? "–" : `${n > 0 ? "+" : ""}${Math.round(n * 100)}%`);

/** Subject always gets the accent; opponents take the other colours in rank order. */
export function seriesColors(people: PersonStats[]): Record<string, string> {
  const palette = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)"];
  const colors: Record<string, string> = {};
  let i = 0;
  for (const p of people) colors[p.id] = p.role === "subject" ? "var(--accent)" : palette[i++ % palette.length];
  return colors;
}

/** Ranked horizontal bars: how many people are talking about each person. */
export function RankBars({ people }: { people: PersonStats[] }) {
  const max = Math.max(1, ...people.map((p) => p.talking));
  return (
    <div>
      {people.map((p) => (
        <div className="rank-row" key={p.id}>
          <span className="rank-name" title={p.nameEn}>
            {p.nameEn}
          </span>
          <div className="rank-track" role="img" aria-label={`${p.nameEn}: ${fmt(p.talking)} people talking`}>
            <div className={`rank-fill ${p.role}`} style={{ width: `${(p.talking / max) * 100}%` }} />
          </div>
          <span className="num">{fmt(p.talking)}</span>
        </div>
      ))}
    </div>
  );
}

/** Positive / neutral / negative share per person. Each segment shows its own percentage. */
export function ToneBars({ people }: { people: PersonStats[] }) {
  return (
    <div>
      <div className="legend">
        <span><i style={{ background: "var(--pos)" }} />Positive</span>
        <span><i style={{ background: "var(--neu)" }} />Neutral</span>
        <span><i style={{ background: "var(--neg)" }} />Negative</span>
      </div>
      {people.map((p) => (
        <div className="tone-row" key={p.id}>
          <div className="tone-head">
            <strong>{p.nameEn}</strong>
            <span className="sub num">{fmt(p.mentions)} items</span>
          </div>
          {p.mentions === 0 ? (
            <p className="sub">No items in this period.</p>
          ) : (
            <div
              className="tone-bar"
              role="img"
              aria-label={`${p.nameEn}: ${pct(p.positive / p.mentions)} positive, ${pct(p.neutral / p.mentions)} neutral, ${pct(p.negative / p.mentions)} negative`}
            >
              {(["positive", "neutral", "negative"] as const).map((tone) => {
                const share = p[tone] / p.mentions;
                return share > 0 ? (
                  <span key={tone} className={tone.slice(0, 3)} style={{ width: `${share * 100}%` }}>
                    {share >= 0.08 ? pct(share) : ""}
                  </span>
                ) : null;
              })}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function niceMax(value: number) {
  if (value <= 0) return 10;
  const pow = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * pow >= value / 4)! * pow;
  return Math.ceil(value / step) * step;
}

/** One line per person over 12-hour buckets, labelled at the line's end. */
export function HistoryChart({ people, points }: { people: PersonStats[]; points: HistoryPoint[] }) {
  const W = 720;
  const H = 300;
  const m = { top: 14, right: 118, bottom: 30, left: 48 };
  const buckets = [...new Set(points.map((p) => p.bucket.getTime()))].sort((a, b) => a - b);
  if (buckets.length < 2) return <p className="sub">Not enough snapshots yet. The chart fills in after two collection runs.</p>;

  const colors = seriesColors(people);
  const yMax = niceMax(Math.max(...points.map((p) => p.talking)));
  const x = (t: number) => m.left + ((t - buckets[0]) / (buckets[buckets.length - 1] - buckets[0])) * (W - m.left - m.right);
  const y = (v: number) => H - m.bottom - (v / yMax) * (H - m.top - m.bottom);

  const series = people
    .map((person) => {
      const own = points.filter((p) => p.personId === person.id).sort((a, b) => a.bucket.getTime() - b.bucket.getTime());
      return { person, own, last: own[own.length - 1] };
    })
    .filter((s) => s.own.length > 0);

  // Keep end labels from overlapping: sort by height, then push each at least 14px below the previous.
  const labels = series
    .map((s) => ({ id: s.person.id, name: s.person.nameEn, y: y(s.last.talking) }))
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++) labels[i].y = Math.max(labels[i].y, labels[i - 1].y + 14);

  const dayTicks = buckets.filter((t) => new Date(t).getUTCHours() === 0);
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="People talking about each person over time">
      {yTicks.map((v) => (
        <g key={v}>
          <line className="grid-line" x1={m.left} x2={W - m.right} y1={y(v)} y2={y(v)} />
          <text x={m.left - 8} y={y(v) + 4} textAnchor="end">{fmt(v)}</text>
        </g>
      ))}
      {dayTicks.map((t) => (
        <text key={t} x={x(t)} y={H - 10} textAnchor="middle">
          {new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}
        </text>
      ))}
      <line className="axis" x1={m.left} x2={W - m.right} y1={H - m.bottom} y2={H - m.bottom} />
      {series.map(({ person, own, last }) => (
        <g key={person.id}>
          <polyline
            fill="none"
            stroke={colors[person.id]}
            strokeWidth={person.role === "subject" ? 3 : 2}
            strokeLinejoin="round"
            strokeLinecap="round"
            points={own.map((p) => `${x(p.bucket.getTime()).toFixed(1)},${y(p.talking).toFixed(1)}`).join(" ")}
          />
          <circle cx={x(last.bucket.getTime())} cy={y(last.talking)} r={person.role === "subject" ? 4.5 : 3.5} fill={colors[person.id]} />
        </g>
      ))}
      {labels.map((l) => (
        <text key={l.id} className="series-label" x={W - m.right + 10} y={l.y + 4} style={{ fill: colors[l.id] }}>
          {l.name}
        </text>
      ))}
    </svg>
  );
}

/** Small positive / neutral / negative bar for table cells and tiles. */
export function ToneMini({ positive, neutral, negative }: { positive: number; neutral: number; negative: number }) {
  const total = positive + neutral + negative;
  if (total === 0) return <span className="sub">–</span>;
  return (
    <div
      className="tone-bar mini"
      role="img"
      aria-label={`${positive} positive, ${neutral} neutral, ${negative} negative`}
    >
      {positive > 0 && <span className="pos" style={{ width: `${(positive / total) * 100}%` }} />}
      {neutral > 0 && <span className="neu" style={{ width: `${(neutral / total) * 100}%` }} />}
      {negative > 0 && <span className="neg" style={{ width: `${(negative / total) * 100}%` }} />}
    </div>
  );
}
