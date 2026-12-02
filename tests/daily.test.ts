// Tests for the daily run. Uses the database in DATABASE_URL (run `npm run db:setup` first)
// and a mock AI model, so no API keys are needed.   npm run test:daily
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MockLanguageModelV4 } from "ai/test";
import { adminQuery, pool } from "../src/lib/db";
import { accountKey } from "../src/lib/fingerprint";
import { nameMatcher } from "../src/lib/daily/match";
import { parseRss } from "../src/lib/daily/sources/news";
import { runDaily } from "../src/lib/daily/run";
import type { Person, RawItem, Source } from "../src/lib/daily/types";

after(() => pool.end());

describe("nameMatcher", () => {
  const people: Person[] = [
    { id: "a", name_mn: "Хүрэлсүх", name_en: "Khurelsukh", aliases: ["У.Хүрэлсүх"] },
    { id: "b", name_mn: "Бат", name_en: "Bat", aliases: [] }, // too short to search
  ];
  const match = nameMatcher(people);

  test("finds a name with a Mongolian case ending", () => {
    assert.deepEqual(match("Ерөнхийлөгч Хүрэлсүхийн хэлсэн үг"), ["a"]);
    assert.deepEqual(match("хүрэлсүхэд захидал илгээв"), ["a"]);
  });
  test("finds the English spelling", () => assert.deepEqual(match("President Khurelsukh said"), ["a"]));
  test("does not match inside another word", () => assert.deepEqual(match("АХүрэлсүх"), []));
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

describe("runDaily end to end (mock model, real database)", async () => {
  const URL_PREFIX = "https://test.invalid/daily/";
  const [personA, personB] = await adminQuery<Person>(
    "select id, name_mn, name_en, aliases from person where name_en in ('Candidate A', 'Candidate B') order by name_en",
  );
  const since = new Date(Date.now() - 3600_000);
  const at = new Date(Date.now() - 600_000).toISOString();

  const items = (): RawItem[] => [
    {
      platform: "youtube", kind: "video", url: `${URL_PREFIX}v1`,
      author: { id: "UC-test-small", name: "Small Channel Owner", type: "youtube channel", public: false },
      title: "Нэр дэвшигч А авлигын хэрэгт холбогдсон уу?", text: "Видео тайлбар", publishedAt: at,
      views: 1000, reactions: 50, commentsListed: 3,
      comments: [
        { authorId: "user-1", text: "Энэ худлаа мэдээ, А бол шударга хүн", publishedAt: at, likes: 2 },
        { authorId: "user-2", text: "Хулгайч!", publishedAt: at },
        { authorId: "user-3", text: "👍", publishedAt: at },
      ],
      matched: [personA.id],
    },
    {
      platform: "news", kind: "news", url: `${URL_PREFIX}n1`,
      author: { id: "test-news.mn", name: "test-news.mn", type: "media outlet", public: true },
      title: "Цаг агаарын мэдээ", text: "Маргааш цас орно.", publishedAt: at,
      comments: [], matched: [personB.id],
    },
  ];
  const source: Source = { name: "fake", collect: async () => items() };

  let itemCalls = 0;
  let commentCalls = 0;
  const reply = (obj: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(obj) }],
    finishReason: { unified: "stop" as const, raw: undefined },
    usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } },
    warnings: [],
  });
  const itemsModel = new MockLanguageModelV4({
    doGenerate: async (options) => {
      itemCalls++;
      const prompt = JSON.stringify(options.prompt);
      // The weather article is not really about anyone.
      if (prompt.includes("Цаг агаарын")) {
        return reply({ about: [], summary_en: "Weather.", language: "mn", is_opinion: false, story: { existing: null, title_en: "Weather", is_rumour: false } });
      }
      return reply({
        about: [{ person: "P1", sentiment: "negative", topic: "corruption allegation" }],
        summary_en: "Asks whether Candidate A is involved in a corruption case.",
        language: "mn", is_opinion: false,
        story: { existing: null, title_en: "TEST Claim: Candidate A tied to corruption case", is_rumour: true },
      });
    },
  });
  const commentsModel = new MockLanguageModelV4({
    doGenerate: async () => {
      commentCalls++;
      return reply({
        comments: [
          { n: 1, label: "specific_support", about: [{ person: "P1", sentiment: "positive" }] },
          { n: 2, label: "general_criticism", about: [{ person: "P1", sentiment: "negative" }] },
          // #3 left out on purpose: it must come back as "unclear"
        ],
      });
    },
  });

  const cleanup = async () => {
    await adminQuery("delete from item where url like $1", [`${URL_PREFIX}%`]);
    await adminQuery("delete from story where title_en like 'TEST %'");
    await adminQuery("delete from account where key_hash = any($1)", [
      ["UC-test-small", "user-1", "user-2", "user-3"].map((id) => accountKey("youtube", id)).concat(accountKey("news", "test-news.mn")),
    ]);
  };
  await cleanup();
  const testStart = (await adminQuery<{ now: Date }>("select now()"))[0].now;
  after(async () => {
    await cleanup();
    await adminQuery("delete from collection_run where started_at >= $1", [testStart]);
  });

  const quiet = () => {};
  const models = { items: itemsModel, comments: commentsModel };

  test("first run labels and saves the video, drops the off-topic article", async () => {
    // people: [A, B], so P1 is Candidate A.
    const r = await runDaily({ since, sources: [source], models, people: [personA, personB], log: quiet });
    assert.equal(r.complete, true, r.errors.join("; "));
    assert.equal(r.stats.items_found, 2);
    assert.equal(r.stats.items_not_about_anyone, 1);
    assert.equal(r.stats.items, 1);
    assert.equal(r.stats.comments_new, 3);
    assert.equal(r.stats.stories_created, 1);
    assert.equal(itemCalls, 2);
    assert.equal(commentCalls, 1);

    const [video] = await adminQuery<{ author_label: string; kind: string; comments: number; is_rumour: boolean; status: string }>(
      `select i.author_label, i.kind, i.comments, s.is_rumour, s.status from item i join story s on s.id = i.story_id where i.url = $1`,
      [`${URL_PREFIX}v1`],
    );
    assert.equal(video.kind, "video");
    assert.equal(video.author_label, "youtube account", "a small channel keeps no name");
    assert.equal(video.comments, 3, "read X of Y uses the listed count");
    assert.equal(video.is_rumour, true);
    assert.equal(video.status, "unverified");

    const labels = await adminQuery<{ label: string }>(
      `select c.label from comment c join item i on i.id = c.item_id where i.url = $1 order by c.text_original`,
      [`${URL_PREFIX}v1`],
    );
    assert.deepEqual(labels.map((l) => l.label).sort(), ["general_criticism", "specific_support", "unclear"]);

    const names = await adminQuery<{ n: number }>(
      "select count(*)::int as n from account where key_hash = any($1) and display_name is not null",
      [["user-1", "user-2", "UC-test-small"].map((id) => accountKey("youtube", id))],
    );
    assert.equal(names[0].n, 0, "private accounts carry no name");
  });

  test("second run with the same data labels nothing again", async () => {
    itemCalls = 0;
    commentCalls = 0;
    const r = await runDaily({ since, sources: [source], models, people: [personA, personB], log: quiet });
    assert.equal(r.complete, true, r.errors.join("; "));
    assert.equal(r.stats.items_already_stored, 1);
    assert.equal(r.stats.comments_already_stored, 3);
    assert.equal(commentCalls, 0);
    assert.equal(itemCalls, 1, "only the off-topic article, which was never stored, is looked at again");
  });

  test("a failed source marks the run incomplete but keeps the rest", async () => {
    const broken: Source = { name: "broken", collect: async () => { throw new Error("down"); } };
    const r = await runDaily({ since, sources: [broken, source], models, people: [personA, personB], log: quiet });
    assert.equal(r.complete, false);
    assert.match(r.errors[0], /broken failed: down/);
    assert.equal(r.stats.items_found, 2);
  });
});
