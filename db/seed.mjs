// Placeholder data so the pages have something to show.
// The people, stories, accounts and comments here are invented. Replace them with real
// data, then delete this.
// Usage: npm run db:seed   (safe to re-run: it clears the tables first)
import { createHash } from "node:crypto";
import pg from "pg";

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

// Same rules as src/lib/fingerprint.ts, repeated here so the seed runs without a build step.
const sha = (s) => createHash("sha256").update(s).digest("hex");
const SALT = process.env.ACCOUNT_SALT ?? "dev-salt";
const accountKey = (platform, id) => sha(`${SALT}:${platform}:${id.trim().toLowerCase()}`);
const fingerprint = (text) => {
  const norm = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return norm.length < 25 || norm.split(" ").length < 5 ? null : sha(norm);
};

// Small deterministic random generator, so every seed gives the same numbers.
let state = 20261111;
const rand = () => {
  state = (state * 1664525 + 1013904223) % 4294967296;
  return state / 4294967296;
};
const pick = (list) => list[Math.floor(rand() * list.length)];
const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const MIN = 60 * 1000;
const now = Date.now();
const lastBucket = Math.floor(now / (12 * HOUR)) * 12 * HOUR;

// The seed empties every table first. Refuse when real people are in the database.
const real = await client.query("select count(*)::int as n from person where name_en not like 'Candidate %'");
if (real.rows[0].n > 0 && !process.argv.includes("--force")) {
  console.error(`Refusing to seed: ${real.rows[0].n} real people are in the database and seeding deletes everything.`);
  console.error("Run with --force only if you really want to wipe them.");
  await client.end();
  process.exit(1);
}

await client.query("begin");
await client.query(
  `truncate analysis_run, advice_note, rumour, tracked_person, membership, tenant,
            comment_mention, comment, mention, item, story, account, snapshot, channel, person cascade`,
);

// ───────────── Accounts ─────────────

async function addAccount(platform, externalId, fields = {}) {
  const { rows } = await client.query(
    `insert into account (platform, key_hash, is_public, display_name, account_type,
                          joined_at, followers, following, total_posts, profile_read_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, case when $6::date is not null then now() end) returning id`,
    [
      platform,
      accountKey(platform, externalId),
      fields.isPublic ?? false,
      fields.name ?? null,
      fields.type ?? null,
      fields.joined ?? null,
      fields.followers ?? null,
      fields.following ?? null,
      fields.posts ?? null,
    ],
  );
  return rows[0].id;
}

// Ordinary accounts: long-standing, modest audiences. No names are stored.
const ordinary = { facebook: [], x: [], youtube: [], news: [] };
for (const [platform, count] of [["facebook", 220], ["x", 90], ["youtube", 50], ["news", 30]]) {
  for (let i = 0; i < count; i++) {
    const showsProfile = platform === "x" || platform === "youtube";
    const joined = new Date(Date.UTC(between(2010, 2023), between(0, 11), between(1, 28)));
    const yearsOld = (now - joined.getTime()) / (365 * DAY);
    ordinary[platform].push(
      await addAccount(platform, `demo-${platform}-${i}`, showsProfile
        ? {
            joined: joined.toISOString().slice(0, 10),
            followers: between(60, 9000),
            following: between(50, 3000),
            posts: Math.round(yearsOld * between(150, 2500)),
          }
        : {}),
    );
  }
}

// Public actors: these may carry a name.
const outlets = {};
for (const name of ["Example News", "Sample Daily", "Demo Wire"]) {
  outlets[name] = await addAccount("news", `outlet-${name}`, { isPublic: true, name, type: "media outlet" });
}
const blogs = {};
for (const name of ["Example Blog", "Opinion Notes"]) {
  blogs[name] = await addAccount("news", `blog-${name}`, { isPublic: true, name, type: "blog" });
}

// ───────────── People, snapshots, stories, items, comments ─────────────

// rumourStarts: how many days ago each rumour about this person first appeared.
const people = [
  { en: "Candidate A", mn: "Нэр дэвшигч А", party: "Party One", base: 18000, rumourStarts: [9, 5, 2] },
  { en: "Candidate B", mn: "Нэр дэвшигч Б", party: "Party Two", base: 14500, rumourStarts: [5, 1] },
  { en: "Candidate C", mn: "Нэр дэвшигч В", party: "Party Three", base: 9800, rumourStarts: [] },
  { en: "Candidate D", mn: "Нэр дэвшигч Г", party: "Party One", base: 6200, rumourStarts: [12, 2] },
  { en: "Candidate E", mn: "Нэр дэвшигч Д", party: "Independent", base: 2100, rumourStarts: [7] },
];

// [title, status, chance an item is positive]
const rumourTemplates = [
  ["Claim: project funds were misused", "unverified", 0.08],
  ["Claim: a quote shared as a poster", "confirmed_false", 0.15],
  ["Claim: hidden business interests", "unverified", 0.1],
];
// [title, chance an item is positive, topic]
const newsTemplates = [
  ["Road project opening", 0.7, "Roads and transport"],
  ["Town hall meeting in the district", 0.55, "Campaign events"],
  ["Jobs plan announced", 0.6, "Jobs"],
  ["Statement on air quality", 0.45, "Air quality"],
  ["Visit to a local school", 0.75, "Local projects"],
];

const platformOf = { news: "news", blog: "news", post: "facebook", tweet: "x", video: "youtube" };
const commentRange = { news: [0, 3], blog: [0, 2], post: [4, 14], tweet: [0, 5], video: [3, 10] };
// Share of listed comments that could be read. Facebook shows only part without an approved app.
const readShare = { news: 1, blog: 1, post: 0.45, tweet: 0.8, video: 1 };

let commentNo = 0;
async function addComment(itemId, personId, accountId, { tone, at, text, label }) {
  const body = text ?? `Placeholder ${tone} comment number ${++commentNo} about this story`;
  const { rows } = await client.query(
    `insert into comment (item_id, account_id, text_original, published_at, likes, label, text_hash)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [itemId, accountId, body, new Date(Math.min(at, now)), between(0, 60), label, fingerprint(body)],
  );
  await client.query("insert into comment_mention (comment_id, person_id, sentiment) values ($1, $2, $3)", [
    rows[0].id,
    personId,
    tone,
  ]);
}

const labelFor = (tone) =>
  tone === "negative"
    ? rand() < 0.15 ? "specific_criticism" : "general_criticism"
    : tone === "positive"
      ? rand() < 0.2 ? "specific_support" : "general_support"
      : rand() < 0.25 ? "share" : "unclear";

async function addStory(person, { title, isRumour, status, lean, topic, startDaysAgo, count }) {
  const start = now - startDaysAgo * DAY + 3 * HOUR;
  const story = await client.query(
    `insert into story (title_en, is_rumour, status, first_seen_at) values ($1, $2, $3, $4) returning id`,
    [`${title} (${person.en})`, isRumour, status, new Date(start)],
  );
  const storyId = story.rows[0].id;

  for (let i = 0; i < count; i++) {
    // Rumours live mostly in posts and tweets; ordinary stories lean toward news.
    const kind = isRumour
      ? pick(["post", "post", "post", "tweet", "tweet", "blog", "news", "video"])
      : pick(["news", "news", "post", "post", "tweet", "blog", "video"]);
    const platform = platformOf[kind];
    const roll = rand();
    const tone = roll < lean ? "positive" : roll < lean + 0.2 ? "neutral" : "negative";

    let accountId, authorLabel, authorType;
    if (kind === "news" || kind === "blog") {
      const book = kind === "news" ? outlets : blogs;
      authorLabel = pick(Object.keys(book));
      accountId = book[authorLabel];
      authorType = kind === "news" ? "media outlet" : "blog";
    } else {
      accountId = pick(ordinary[platform]);
      authorLabel = `${platform} account`;
      authorType = "public (not named)";
    }

    const publishedAt = i === 0 ? start : start + rand() * (now - start);
    const [lo, hi] = commentRange[kind];
    const read = between(lo, hi);
    const listed = Math.max(read, Math.round(read / readShare[kind]));

    const item = await client.query(
      `insert into item (platform, kind, story_id, account_id, author_label, author_type, summary_en, language,
                         published_at, reactions, comments, shares)
       values ($1, $2, $3, $4, $5, $6, $7, 'mn', $8, $9, $10, $11) returning id`,
      [
        platform, kind, storyId, accountId, authorLabel, authorType,
        `Placeholder ${tone} ${kind} on "${title}"`,
        new Date(publishedAt),
        Math.round(rand() * (isRumour ? 2400 : 700)),
        listed,
        Math.round(rand() * 150),
      ],
    );
    const itemId = item.rows[0].id;
    await client.query("insert into mention (item_id, person_id, sentiment, topic) values ($1, $2, $3, $4)", [
      itemId, person.id, tone, topic,
    ]);
    person.items.push({ id: itemId, kind, platform, isRumour, at: publishedAt });

    // Comments run a little more negative than the posts they sit under.
    for (let c = 0; c < read; c++) {
      const r = rand();
      const cTone = r < lean * 0.8 ? "positive" : r < lean * 0.8 + 0.15 ? "neutral" : "negative";
      await addComment(itemId, person.id, pick(ordinary[platform]), {
        tone: cTone,
        at: publishedAt + rand() * 2 * DAY,
        label: labelFor(cTone),
      });
    }
  }
  return storyId;
}

for (const p of people) {
  const { rows } = await client.query(
    `insert into person (name_mn, name_en, aliases, party, office, constituency)
     values ($1, $2, $3, $4, 'Candidate', 'District 1') returning id`,
    [p.mn, p.en, [p.en, p.mn], p.party],
  );
  p.id = rows[0].id;
  p.items = [];

  const slug = p.en.toLowerCase().replace(/\s+/g, "-");
  const ch = await client.query(
    `insert into channel (person_id, platform, external_id, url)
     values ($1, 'facebook', $2, $3) returning id`,
    [p.id, `demo-${slug}`, `https://facebook.com/demo-${slug}`],
  );

  // 14 days of twice-daily snapshots.
  let talking = p.base;
  let followers = p.base * 6;
  for (let i = 27; i >= 0; i--) {
    talking = Math.max(50, Math.round(talking * (0.93 + rand() * 0.15)));
    followers += Math.round(rand() * 120);
    await client.query(
      "insert into snapshot (channel_id, taken_at, followers, talking_about) values ($1, $2, $3, $4)",
      [ch.rows[0].id, new Date(lastBucket - i * 12 * HOUR + HOUR), followers, talking],
    );
  }

  const scale = p.base / 18000;
  p.rumourStories = [];
  for (const [i, startDaysAgo] of p.rumourStarts.entries()) {
    const [title, status, lean] = rumourTemplates[i % rumourTemplates.length];
    p.rumourStories.push(
      await addStory(p, {
        title, isRumour: true, status, lean, topic: "Integrity claims", startDaysAgo,
        count: Math.round(8 + scale * 22 + rand() * 6),
      }),
    );
  }
  for (const [title, lean, topic] of newsTemplates) {
    await addStory(p, {
      title, isRumour: false, status: "confirmed_true", lean, topic,
      startDaysAgo: 1 + Math.floor(rand() * 11),
      count: Math.round(3 + scale * 9 + rand() * 4),
    });
  }
}

// ───────────── Planted patterns, so the Accounts page has something to find ─────────────

const [candA, candB] = people;
const rumourPosts = (p, kind) => p.items.filter((it) => it.isRumour && it.kind === kind).sort((x, y) => x.at - y.at);
const newsPosts = (p, kind) => p.items.filter((it) => !it.isRumour && it.kind === kind);

// 1. Six small Facebook accounts paste the same text under one rumour post within 25 minutes.
{
  const target = rumourPosts(candA, "post")[0];
  const text = "Everyone should know what this candidate did with the project money, share this before it is deleted";
  for (let i = 0; i < 6; i++) {
    const acc = await addAccount("facebook", `demo-paste-${i}`, { followers: between(3, 40) });
    await addComment(target.id, candA.id, acc, { tone: "negative", at: target.at + HOUR + i * 4 * MIN, text, label: "general_criticism" });
  }
}

// 2. One new, very busy X account: joined five months ago, 12K posts, repeats itself, posts in a burst.
{
  const acc = await addAccount("x", "demo-heavy", {
    joined: new Date(now - 150 * DAY).toISOString().slice(0, 10), followers: 128, following: 145, posts: 12100,
  });
  const tweets = rumourPosts(candA, "tweet");
  const repeated = "They say the victims of this scheme lost everything and nobody in office has answered for it";
  for (let i = 0; i < 11; i++) {
    const target = tweets[i % tweets.length];
    await addComment(target.id, candA.id, acc, {
      tone: "negative",
      at: tweets[0].at + 2 * HOUR + (i < 5 ? i * 90 * 1000 : i * 3 * HOUR), // first five within eight minutes
      text: i < 4 ? repeated : undefined,
      label: "general_criticism",
    });
  }
}

// 3. Eight Facebook accounts that attack Candidate A and praise Candidate B.
{
  const against = rumourPosts(candA, "post");
  const forB = newsPosts(candB, "post");
  for (let i = 0; i < 8; i++) {
    const acc = await addAccount("facebook", `demo-aligned-${i}`, {});
    for (let k = 0; k < 3; k++) {
      const a = against[(i + k) % against.length];
      await addComment(a.id, candA.id, acc, { tone: "negative", at: a.at + (5 + i * 7 + k * 31) * HOUR / 4, label: "general_criticism" });
      const b = forB[(i + k) % forB.length];
      await addComment(b.id, candB.id, acc, { tone: "positive", at: b.at + (3 + i * 5 + k * 23) * HOUR / 4, label: "general_support" });
    }
  }
}

// ───────────── Tenants ─────────────

// Two rival campaigns. Each is the other's opponent, which is the case to get right.
const tenants = [
  { slug: "demo-a", name: "Campaign A (demo)", subject: 0, opponents: [1, 2, 3], user: "dev-user-a" },
  { slug: "demo-b", name: "Campaign B (demo)", subject: 1, opponents: [0, 2, 4], user: "dev-user-b" },
];

for (const t of tenants) {
  const { rows } = await client.query("insert into tenant (slug, name, collect) values ($1, $2, false) returning id", [t.slug, t.name]);
  const tenantId = rows[0].id;
  const subject = people[t.subject];

  await client.query("insert into membership (tenant_id, user_id, email, role) values ($1, $2, $3, 'owner')", [
    tenantId, t.user, `${t.user}@example.com`,
  ]);
  await client.query("insert into tracked_person (tenant_id, person_id, role) values ($1, $2, 'subject')", [
    tenantId, subject.id,
  ]);
  for (const i of t.opponents) {
    await client.query("insert into tracked_person (tenant_id, person_id, role) values ($1, $2, 'opponent')", [
      tenantId, people[i].id,
    ]);
  }

  // The tenant's private assessment of the first two rumours about its own candidate.
  await client.query(
    `insert into rumour (tenant_id, person_id, story_id, claim, first_seen_at, status, risk, coordination, evidence) values
      ($1, $2, $3, 'Placeholder claim: project funds were misused', now() - interval '5 days', 'unverified', 'high', 'medium',
       'Same text pasted by six accounts within 25 minutes. No record of who supplied it.'),
      ($1, $2, $4, 'Placeholder claim: a quote shared as a poster', now() - interval '2 days', 'confirmed_false', 'medium', 'low',
       'Rated false by a fact-checker. The quoted statement does not exist.')`,
    [tenantId, subject.id, subject.rumourStories[0], subject.rumourStories[1]],
  );
  await client.query(
    `insert into advice_note (tenant_id, person_id, title, body, measure) values
      ($1, $2, 'Answer the specific claim with a record',
       'Publish the primary document for the funds claim on a channel the campaign runs.',
       'Share of critical items about this claim, two weeks after'),
      ($1, $2, 'Reply within one day',
       'Put out a short holding statement within 24 hours of a new claim.',
       'Days from a new claim to the first answer')`,
    [tenantId, subject.id],
  );
  await client.query(
    "insert into analysis_run (tenant_id, finished_at, summary, items_read) values ($1, now(), 'Seed data loaded', 0)",
    [tenantId],
  );
}

await client.query("commit");
const counts = await client.query(
  "select (select count(*) from item) items, (select count(*) from comment) comments, (select count(*) from account) accounts",
);
await client.end();
console.log("seeded", people.length, "people,", tenants.length, "tenants,", JSON.stringify(counts.rows[0]));
