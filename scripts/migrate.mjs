// Applies db/*.sql in file-name order, once each. Usage: npm run db:migrate
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "db");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

await client.query(
  "create table if not exists _migration (name text primary key, applied_at timestamptz not null default now())",
);
const done = new Set((await client.query("select name from _migration")).rows.map((r) => r.name));

for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
  if (done.has(file)) continue;
  const sql = readFileSync(join(dir, file), "utf8");
  try {
    await client.query("begin");
    await client.query(sql);
    await client.query("insert into _migration (name) values ($1)", [file]);
    await client.query("commit");
    console.log("applied", file);
  } catch (err) {
    await client.query("rollback");
    console.error("failed", file, "-", err.message);
    process.exitCode = 1;
    break;
  }
}
await client.end();
