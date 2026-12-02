// The label queue, for a Claude Code session (see .claude/skills/label-queue/SKILL.md).
//   npm run queue:status
//   npm run queue:next [-- --items=10 --comments=300]   claim a batch, write .label-work/<id>.json
//   npm run queue:save -- .label-work/<id>.answers.json  check and save the answers
//   npm run queue:release -- <batch_id>                 give a batch back unlabelled
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { adminQuery, pool } from "../src/lib/db";
import { answerSchema, applyAnswers, buildBatch, type BatchMeta } from "../src/lib/daily/labels";
import { claimBatch, completeBatch, loadClaimed, queueStatus } from "../src/lib/daily/queue";
import type { Person } from "../src/lib/daily/types";

const WORK = join(process.cwd(), ".label-work");
const [cmd, ...rest] = process.argv.slice(2);
const flags = Object.fromEntries(rest.filter((a) => a.startsWith("--")).map((a) => {
  const [k, v] = a.slice(2).split("=");
  return [k, v ?? "true"];
}));
const positional = rest.filter((a) => !a.startsWith("--"));

async function status() {
  const s = await queueStatus();
  console.log(`Queue: ${s.items} items (${s.new_items} new, ${s.items - s.new_items} with new comments only), ${s.comments} comments waiting.`);
  if (s.claimed) console.log(`${s.claimed} items are in a batch being labelled.`);
  if (s.stuck) console.log(`${s.stuck} items failed too often and are skipped; check them in label_queue.`);
  if (s.oldest) console.log(`Oldest waiting since ${new Date(s.oldest).toISOString()}.`);
  if (!s.items) console.log("QUEUE EMPTY");
}

async function next() {
  const maxItems = Number(flags.items ?? 10);
  const commentBudget = Number(flags.comments ?? 300);
  const batchId = `b${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`;

  const people = await adminQuery<Person & { party: string | null }>(
    `select distinct p.id, p.name_mn, p.name_en, p.aliases, p.party from person p
     join tracked_person tp on tp.person_id = p.id join tenant t on t.id = tp.tenant_id and t.collect
     order by p.name_en`,
  );
  const rows = await claimBatch(batchId, maxItems);
  if (!rows.length) {
    console.log("QUEUE EMPTY");
    return;
  }
  // Recent stories about the people being labelled, so the labeller can file items under them.
  const stories = await adminQuery<{ id: string; title_en: string; is_rumour: boolean }>(
    `select s.id, s.title_en, s.is_rumour from story s
     where s.first_seen_at > now() - interval '30 days'
       and exists (select 1 from item i join mention m on m.item_id = i.id
                   where i.story_id = s.id and m.person_id = any($1))
     order by s.first_seen_at desc limit 200`,
    [people.map((p) => p.id)],
  );
  const batch = buildBatch(batchId, people, stories, rows, commentBudget);
  mkdirSync(WORK, { recursive: true });
  const file = join(WORK, `${batchId}.json`);
  const { _meta, ...forLabeller } = batch;
  writeFileSync(file, JSON.stringify(forLabeller, null, 1));
  writeFileSync(join(WORK, `${batchId}.meta.json`), JSON.stringify(_meta));
  const comments = batch.items.reduce((n, i) => n + i.comments.length, 0);
  console.log(`BATCH ${batchId}: ${batch.items.length} items, ${comments} comments`);
  console.log(`Read:  ${file}`);
  console.log(`Write: ${join(WORK, `${batchId}.answers.json`)}`);
}

async function save() {
  const path = positional[0];
  if (!path) throw new Error("usage: npm run queue:save -- .label-work/<batch_id>.answers.json");
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    console.log(`NOT SAVED: ${path} is not valid JSON (${(err as Error).message}). Fix it and run save again.`);
    process.exitCode = 1;
    return;
  }
  const parsed = answerSchema.safeParse(raw);
  if (!parsed.success) {
    console.log("NOT SAVED: the answers do not match the format. Fix these and run save again:");
    for (const issue of parsed.error.issues.slice(0, 20)) console.log(`  ${issue.path.join(".")}: ${issue.message}`);
    process.exitCode = 1;
    return;
  }
  const metaFile = join(WORK, `${parsed.data.batch_id}.meta.json`);
  if (!existsSync(metaFile)) throw new Error(`batch ${parsed.data.batch_id} not found in ${WORK}`);
  const meta: BatchMeta = JSON.parse(readFileSync(metaFile, "utf8"));
  const batch = { batch_id: meta.batch_id };

  const rows = await loadClaimed(batch.batch_id);
  if (!rows.size) {
    console.log(`NOT SAVED: batch ${batch.batch_id} is no longer claimed (it expired after 2 hours). Run queue:next for a new one.`);
    process.exitCode = 1;
    return;
  }
  const applied = applyAnswers(meta, parsed.data, rows);
  const stats = await completeBatch(applied);
  console.log(`SAVED ${batch.batch_id}: ${stats.items} items, ${stats.comments_new} comments, ${stats.stories_created} new stories, ` +
    `${stats.dropped} dropped as not about anyone, ${stats.retried} sent back to the queue.`);
  if (stats.comments_left_in_queue) console.log(`${stats.comments_left_in_queue} more comments on these items are still queued.`);
  for (const e of stats.errors) console.log(`  problem: ${e}`);
  for (const f of [`${batch.batch_id}.json`, `${batch.batch_id}.meta.json`]) rmSync(join(WORK, f), { force: true });
  rmSync(path, { force: true });
  process.exitCode = stats.errors.length ? 1 : 0;
}

async function release() {
  const id = positional[0];
  if (!id) throw new Error("usage: npm run queue:release -- <batch_id>");
  const rows = await adminQuery("update label_queue set claimed_at = null, claim_id = null where claim_id = $1 returning id", [id]);
  console.log(`Released ${rows.length} items from ${id}.`);
  for (const f of [`${id}.json`, `${id}.meta.json`]) rmSync(join(WORK, f), { force: true });
}

const commands: Record<string, () => Promise<void>> = { status, next, save, release };

async function main() {
  try {
    const run = commands[cmd];
    if (!run) throw new Error(`unknown command "${cmd}"; use ${Object.keys(commands).join(", ")}`);
    await run();
  } finally {
    await pool.end();
  }
}
main().catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
