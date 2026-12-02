// Runs collection from the command line: YouTube + news sites -> label queue.
//   npm run daily                     collect and queue
//   npm run daily -- --dry-run        show what would be collected; nothing queued
//   npm run daily -- --since=2026-11-25T00:00:00Z
//   npm run daily -- --sources=news   only one source (news, youtube)
import { pool } from "../src/lib/db";
import { runCollection } from "../src/lib/daily/run";
import { newsSource } from "../src/lib/daily/sources/news";
import { youtubeSource } from "../src/lib/daily/sources/youtube";

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "true"];
  }),
);

const all = { news: newsSource, youtube: youtubeSource };
const sources = args.sources
  ? args.sources.split(",").map((s: string) => {
      const src = all[s as keyof typeof all];
      if (!src) throw new Error(`unknown source "${s}"; use ${Object.keys(all).join(", ")}`);
      return src;
    })
  : undefined;

const since = args.since ? new Date(args.since) : undefined;
if (since && Number.isNaN(since.getTime())) throw new Error(`--since is not a date: ${args.since}`);

async function main() {
  try {
    const result = await runCollection({ dryRun: args["dry-run"] === "true", since, sources });
    if (!args["dry-run"]) console.log("\nNext: label the queue in Claude Code with /label-queue (or npm run queue:status).");
    if (result.errors.length) console.log(`\n${result.errors.length} problem(s):\n- ${result.errors.join("\n- ")}`);
    process.exitCode = result.complete ? 0 : 1;
  } finally {
    await pool.end();
  }
}
main();
