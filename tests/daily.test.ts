// Tests for collection and the label queue. Uses the database in DATABASE_URL
// (run `npm run db:setup` first). No API keys needed.   npm run test:daily
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { adminQuery, pool } from "../src/lib/db";
import { accountKey } from "../src/lib/fingerprint";
import { nameMatcher } from "../src/lib/daily/match";
import { parseRss } from "../src/lib/daily/sources/news";
import { runCollection } from "../src/lib/daily/run";
import { claimBatch, completeBatch, loadClaimed } from "../src/lib/daily/queue";
import { applyAnswers, buildBatch, type Answers } from "../src/lib/daily/labels";
import type { Person, RawItem, Source } from "../src/lib/daily/types";

after(() => pool.end());

describe("nameMatcher", () => {
  const people: Person[] = [
    { id: "a", name_mn: "Г.Занданшатар", name_en: "G. Zandanshatar", aliases: ["Занданшатар"] },
    { id: "b", name_mn: "Бат", name_en: "Bat", aliases: [] }, // too short to search
    { id: "c", name_mn: "Ж.Энхбаяр", name_en: "J. Enkhbayar", aliases: [] },
  ];
  const match = nameMatcher(people);

  test("finds a name with a Mongolian case ending", () => {
    assert.deepEqual(match("Ерөнхий сайд Занданшатарын хэлсэн үг"), ["a"]);
    assert.deepEqual(match("занданшатарт захидал илгээв"), ["a"]);
  });
  test("finds the English spelling", () => assert.deepEqual(match("Speaker G. Zandanshatar said"), ["a"]));
  test("an initial matches with or without a space", () => {
    assert.deepEqual(match("Ж.Энхбаярын санал"), ["c"]);
    assert.deepEqual(match("Ж. Энхбаяр хэлэв"), ["c"]);
  });
  test("a common name needs its initial", () => assert.deepEqual(match("Н.Энхбаяр мэдэгдэл хийв"), []));
  test("does not match inside another word", () => assert.deepEqual(match("АЗанданшатар"), []));
  test("ignores names shorter than four letters", () => assert.deepEqual(match("Бат ирлээ"), []));
});

describe("parseRss", () => {
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>iKon.mn</title>
    <item><title>Хүрэлсүх &quot;шинэ&quot; хууль</title><link>https://ikon.mn/n/1</link>
      <description><![CDATA[<p>Нэгдүгээр &amp; догол.</p><p>Хоёрдугаар&nbsp;догол.</p>]]></description>
      <pubDate>Wed, 02 Dec 2026 09:09:00 +0800</pubDate></item>
    <item><title>No date</title><link>https://ikon.mn/n/2</link></item>
  </channel></rss>`;
  const { channel, entries } = parseRss(xml);

  test("reads the channel and skips items without a date", () => {
    assert.equal(channel, "iKon.mn");
    assert.equal(entries.length, 1);
  });
  test("decodes entities, unwraps CDATA and keeps paragraphs", () => {
    assert.equal(entries[0].title, 'Хүрэлсүх "шинэ" хууль');
    assert.equal(entries[0].text, "Нэгдүгээр & догол.\nХоёрдугаар догол.");
    assert.equal(entries[0].publishedAt, "2026-12-02T01:09:00.000Z");
  });
});

describe("collect -> queue -> label -> save (real database)", async () => {
  const URL_PREFIX = "https://test.invalid/daily/";
  const [personA, personB] = await adminQuery<Person & { party: string | null }>(
    "select id, name_mn, name_en, aliases, party from person where name_en in ('Candidate A', 'Candidate B') order by name_en",
  );
  const people = [personA, personB];
  const since = new Date(Date.now() - 3600_000);
  const at = new Date(Date.now() - 600_000).toISOString();
  const quiet = () => {};

  let comments = [
    { authorId: "user-1", text: "Энэ худлаа мэдээ, А бол шударга хүн", publishedAt: at, likes: 2 },
    { authorId: "user-2", text: "Хулгайч!", publishedAt: at },
    { authorId: "user-3", text: "👍", publishedAt: at },
  ];
  const items = (): RawItem[] => [
    {
      platform: "youtube", kind: "video", url: `${URL_PREFIX}v1`,
      author: { id: "UC-test-small", name: "Small Channel Owner", type: "youtube channel", public: false },
      title: "Нэр дэвшигч А авлигын хэрэгт холбогдсон уу?", text: "Видео тайлбар", publishedAt: at,
      views: 1000, reactions: 50, commentsListed: comments.length, comments: [...comments], matched: [personA.id],
    },
    {
      platform: "news", kind: "news", url: `${URL_PREFIX}n1`,
      author: { id: "test-news.mn", name: "test-news.mn", type: "media outlet", public: true },
      title: "Цаг агаарын мэдээ", text: "Маргааш цас орно.", publishedAt: at, comments: [], matched: [personB.id],
    },
  ];
  const source: Source = { name: "fake", collect: async () => items() };

  const cleanup = async () => {
    await adminQuery("delete from label_queue where url like $1", [`${URL_PREFIX}%`]);
    await adminQuery("delete from item where url like $1", [`${URL_PREFIX}%`]);
    await adminQuery("delete from story where title_en like 'TEST %'");
    await adminQuery("delete from account where key_hash = any($1)", [
      ["UC-test-small", "user-1", "user-2", "user-3", "user-4"].map((id) => accountKey("youtube", id)).concat(accountKey("news", "test-news.mn")),
    ]);
  };
  await cleanup();
  const testStart = (await adminQuery<{ now: Date }>("select now()"))[0].now;
  after(async () => {
    await cleanup();
    await adminQuery("delete from collection_run where started_at >= $1", [testStart]);
  });

  const testRows = async () =>
    (await adminQuery<{ url: string; item: unknown; stored: boolean; dropped: boolean }>(
      "select url, item, stored, dropped_at is not null as dropped from label_queue where url like $1 order by url",
      [`${URL_PREFIX}%`],
    ));

  test("collection queues both items with scrambled ids and no private names", async () => {
    const r = await runCollection({ since, sources: [source], people, log: quiet });
    assert.equal(r.complete, true, r.errors.join("; "));
    assert.equal(r.stats.items_queued, 2);
    assert.equal(r.stats.comments_queued, 3);
    const rows = await testRows();
    const json = JSON.stringify(rows);
    for (const raw of ["user-1", "user-2", "UC-test-small", "Small Channel Owner"]) {
      assert.ok(!json.includes(raw), `${raw} must not be stored in the queue`);
    }
    assert.ok(json.includes(accountKey("youtube", "user-1")));
  });

  test("collecting again queues nothing twice", async () => {
    const r = await runCollection({ since, sources: [source], people, log: quiet });
    assert.equal(r.stats.items_queued, 0);
    assert.equal(r.stats.comments_queued, 0);
  });

  test("a batch is labelled and saved; leftover comments stay queued; off-topic is dropped", async () => {
    const rows = (await claimBatch("test-batch-1", 50)).filter((r) => r.url.startsWith(URL_PREFIX));
    assert.equal(rows.length, 2);
    // Budget of 2 comments: the video's third comment must wait for the next batch.
    const batch = buildBatch("test-batch-1", people, [], rows, 2);
    const video = batch.items.find((i) => i.platform === "youtube")!;
    const news = batch.items.find((i) => i.platform === "news")!;
    assert.equal(video.comments.length, 2);
    assert.match(video.comments_note ?? "", /1-2 of 3/);
    assert.equal(video.by, "youtube account", "a small channel's name is not shown");

    const answers: Answers = {
      batch_id: "test-batch-1",
      items: [
        {
          n: video.n,
          about: [{ person: "P1", sentiment: "negative", topic: "corruption allegation" }, { person: "P9", sentiment: "positive" }],
          summary_en: "Asks whether Candidate A is involved in a corruption case.", language: "mn", is_opinion: false,
          story: { existing: null, title_en: "TEST Claim: Candidate A tied to corruption case", is_rumour: true },
          // comment 2 left out on purpose: it must be saved as "unclear"
          comments: [{ n: 1, label: "specific_support", about: [{ person: "p1", sentiment: "positive" }] }],
        },
        { n: news.n, about: [], summary_en: "Weather.", language: "mn", is_opinion: false,
          story: { existing: null, title_en: "Weather", is_rumour: false }, comments: [] },
      ],
    };
    const stats = await completeBatch(applyAnswers(batch._meta, answers, await loadClaimed("test-batch-1")));
    assert.deepEqual(stats.errors, []);
    assert.equal(stats.items, 1);
    assert.equal(stats.comments_new, 2);
    assert.equal(stats.dropped, 1);
    assert.equal(stats.comments_left_in_queue, 1);

    const [saved] = await adminQuery<{ author_label: string; is_rumour: boolean; status: string; people: number }>(
      `select i.author_label, s.is_rumour, s.status, (select count(*)::int from mention m where m.item_id = i.id) as people
       from item i join story s on s.id = i.story_id where i.url = $1`,
      [`${URL_PREFIX}v1`],
    );
    assert.equal(saved.author_label, "youtube account");
    assert.equal(saved.is_rumour, true);
    assert.equal(saved.status, "unverified");
    assert.equal(saved.people, 1, "an unknown person key (P9) is ignored");

    const labels = await adminQuery<{ label: string }>(
      "select c.label from comment c join item i on i.id = c.item_id where i.url = $1", [`${URL_PREFIX}v1`],
    );
    assert.deepEqual(labels.map((l) => l.label).sort(), ["specific_support", "unclear"]);

    const left = await testRows();
    assert.deepEqual(left.map((r) => [r.url.slice(-2), r.stored, r.dropped]), [["n1", false, true], ["v1", true, false]]);
  });

  test("the leftover comment comes back as comments-only, with who the item is about", async () => {
    const rows = (await claimBatch("test-batch-2", 50)).filter((r) => r.url.startsWith(URL_PREFIX));
    assert.equal(rows.length, 1, "the dropped article is not handed out again");
    const batch = buildBatch("test-batch-2", people, [], rows, 300);
    assert.equal(batch.items[0].needs, "comments_only");
    assert.deepEqual(batch.items[0].about, ["P1"]);
    assert.equal(batch.items[0].comments.length, 1);
    const stats = await completeBatch(applyAnswers(batch._meta, {
      batch_id: "test-batch-2",
      items: [{ n: 1, comments: [{ n: 1, label: "share", about: [] }] }],
    }, await loadClaimed("test-batch-2")));
    assert.equal(stats.comments_new, 1);
    assert.deepEqual((await testRows()).map((r) => r.url.slice(-2)), ["n1"], "only the dropped marker remains");
  });

  test("a new comment later is queued; the dropped article is not", async () => {
    comments = [...comments, { authorId: "user-4", text: "Шинэ сэтгэгдэл", publishedAt: new Date().toISOString() }];
    const r = await runCollection({ since, sources: [source], people, log: quiet });
    assert.equal(r.stats.comments_queued, 1);
    assert.equal(r.stats.items_queued, 1, "the saved video comes back for its one new comment");
    const rows = await testRows();
    assert.equal(rows.find((x) => x.url.endsWith("n1"))!.dropped, true);
  });

  test("answers for another batch are refused", async () => {
    const rows = (await claimBatch("test-batch-3", 50)).filter((r) => r.url.startsWith(URL_PREFIX));
    const batch = buildBatch("test-batch-3", people, [], rows, 300);
    assert.throws(() => applyAnswers(batch._meta, { batch_id: "other", items: [] }, new Map()), /not test-batch-3/);
  });

  test("a failed source marks the run incomplete but keeps the rest", async () => {
    const broken: Source = { name: "broken", collect: async () => { throw new Error("down"); } };
    const r = await runCollection({ since, sources: [broken, source], people, log: quiet });
    assert.equal(r.complete, false);
    assert.match(r.errors[0], /broken failed: down/);
  });
});
