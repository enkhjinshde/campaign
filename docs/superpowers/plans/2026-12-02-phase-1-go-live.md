# Phase 1 — Go Live Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the app on Vercel against the Supabase database, with collection every 6 hours, labelling every 6 hours from the owner's Mac, and an operator page that shows it all works.

**Architecture:** Local development and production share the Supabase database (owner's decision, 2 Dec): `.env.local` points at Supabase, so the local app, `npm run daily` and `/label-queue` use the real data. Tests and the demo seed use a local Postgres through `TEST_DATABASE_URL` and refuse a remote database. One database-config module used by every entry point fixes the Supabase SSL failure. An operator-only `/admin` page reads `collection_run`, `label_queue` and per-person counts. An env checker and a launchd schedule make the owner's setup steps verifiable. Task 5 is the live rollout.

**Tech Stack:** Next.js 15 App Router, TypeScript, `pg` 8, Postgres 17 (Supabase) / 16 (local), `node:test` via `tsx`, macOS launchd, Claude Code CLI (`claude -p`).

**Spec:** [docs/ROADMAP.md](../../ROADMAP.md) Phase 1, and [README.md](../../../README.md) (data split, isolation, daily run). Owner steps: [personal-tasks.md](../../../personal-tasks.md) 1, 2, 5–8.

## Global Constraints

- Pages read private data only through `withTenant()`; `adminQuery()` only for membership checks, collectors, the label queue and the operator page.
- Never store or print a secret, a raw platform account id, or a private person's name.
- Tests, `db:seed` and anything that deletes test rows run only against a local database (`TEST_DATABASE_URL`); they refuse a remote host. Real data lives only in Supabase.
- No AI API key and no new paid service. Labelling runs through `claude -p` on the owner's Claude subscription.
- Remote database connections are encrypted and verify the server certificate. Skipping verification is allowed only with an explicit `DATABASE_SSL=no-verify`, and it prints a warning.
- Node 22+ (installed: 24). Tests: `npm run test:daily`, `npm run test:isolation`, and new `tests/*.test.ts` run with `tsx --test`.
- Interface text in English for now (Mongolian is Phase 5).

## Review Focus

- A CA certificate pasted into a Vercel variable usually arrives with literal `\n` instead of newlines, or with `\r\n`. It must still work (Task 1 test `decodes escaped newlines`).
- The Supabase pooler URL (port 6543, transaction mode, `?supa=base-pooler.x`) must work with `withTenant()`'s `begin; set local role; set_config(...)`. Task 5 step 4 checks this with a live tenant read.
- A signed-in client who is not an operator and opens `/admin` must get the same 404 as a missing page, never a hint that the page exists (Task 2 test `non-operator gets not found`).
- An incomplete collection run (time limit, source down) must stand out on `/admin`, not look like a quiet day (Task 2 test `flags incomplete runs`).
- A Mac that was asleep at the scheduled time must label when it wakes, not skip until the next slot (Task 4 uses `StartCalendarInterval`, which launchd runs on wake; checked in Task 4 step 4).

---

### Task 1: One database config for every connection (Supabase SSL)

**Files:**
- Create: `src/lib/pg-config.mjs` (plain JS with JSDoc, so `.mjs` scripts and TS both import it)
- Modify: `src/lib/db.ts:5-7`, `scripts/migrate.mjs:8`, `db/seed.mjs:8`, `scripts/add-race.mjs:14`, `tests/isolation.test.mjs:5`
- Modify: `.env.example` (add `DATABASE_CA_CERT`, `DATABASE_SSL`, note the `POSTGRES_URL` fallback)
- Test: `tests/pg-config.test.ts`; add `"test:unit": "tsx --env-file-if-exists=.env.local --test tests/pg-config.test.ts"` to package.json (Tasks 2 and 3 append their test files to it)

**Interfaces:**
- Produces: `pgConfig(env?: Record<string, string | undefined>): { connectionString: string; ssl?: { ca?: string; rejectUnauthorized: boolean } }`
- Produces: `testPgConfig(env?): { connectionString: string }`: uses `TEST_DATABASE_URL` (default `postgresql://localhost:5432/campaign_listening`) and throws `Tests only run against a local database` for a non-local host. Used by `tests/*`, `db/seed.mjs` and `npm run db:migrate:test`.

- [ ] **Step 1: Write the failing tests** in `tests/pg-config.test.ts`

```ts
test("local database: no ssl", () =>
  assert.deepEqual(pgConfig({ DATABASE_URL: "postgresql://localhost:5432/x" }), { connectionString: "postgresql://localhost:5432/x" }));
test("falls back to POSTGRES_URL", () =>
  assert.equal(pgConfig({ POSTGRES_URL: "postgresql://127.0.0.1/y" }).connectionString, "postgresql://127.0.0.1/y"));
test("no url at all throws", () => assert.throws(() => pgConfig({}), /DATABASE_URL/));
test("remote without a certificate throws with the fix", () =>
  assert.throws(() => pgConfig({ DATABASE_URL: "postgresql://u:p@db.supabase.com:6543/postgres?sslmode=require" }), /DATABASE_CA_CERT/));
test("remote with a certificate verifies it and drops sslmode", () => {
  const c = pgConfig({ DATABASE_URL: "postgresql://u:p@h.supabase.com:6543/postgres?sslmode=require&supa=base-pooler.x", DATABASE_CA_CERT: PEM });
  assert.deepEqual(c.ssl, { ca: PEM, rejectUnauthorized: true });
  assert.equal(c.connectionString, "postgresql://u:p@h.supabase.com:6543/postgres?supa=base-pooler.x");
});
test("decodes escaped newlines", () =>
  assert.equal(pgConfig({ DATABASE_URL: REMOTE, DATABASE_CA_CERT: PEM.replaceAll("\n", "\\n") }).ssl?.ca, PEM));
test("accepts CRLF", () =>
  assert.equal(pgConfig({ DATABASE_URL: REMOTE, DATABASE_CA_CERT: PEM.replaceAll("\n", "\r\n") }).ssl?.ca, PEM));
test("tests refuse a remote database", () =>
  assert.throws(() => testPgConfig({ TEST_DATABASE_URL: REMOTE }), /local database/));
test("tests default to the local database", () =>
  assert.equal(testPgConfig({ DATABASE_URL: REMOTE }).connectionString, "postgresql://localhost:5432/campaign_listening"));
test("explicit no-verify", () =>
  assert.deepEqual(pgConfig({ DATABASE_URL: REMOTE, DATABASE_SSL: "no-verify" }).ssl, { rejectUnauthorized: false }));
```
(`PEM` = a short fake `-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----\n`; `REMOTE` = any non-local URL.)

- [ ] **Step 2: Run** `npx tsx --test tests/pg-config.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `pgConfig` in `src/lib/pg-config.mjs`**
  - URL = `DATABASE_URL || POSTGRES_URL`.
  - Local means hostname `localhost`, `127.0.0.1`, `::1`, or ending in `.local`.
  - Otherwise: delete the `sslmode` and `uselibpqcompat` search params (the `ssl` object decides). Use `DATABASE_CA_CERT` with `\\n` → `\n` and `\r\n` → `\n`. With `DATABASE_SSL=no-verify`, write one `console.warn` line. With neither, throw: `Remote database needs DATABASE_CA_CERT (Supabase → Project Settings → Database → SSL certificate) or DATABASE_SSL=no-verify`.
  - Also accept `DATABASE_CA_CERT_FILE` (a path, read with `readFileSync`) so local runs can point at `supabase-ca.crt`.

- [ ] **Step 4: Use it everywhere.** `src/lib/db.ts`, `scripts/migrate.mjs` and `scripts/add-race.mjs` use `pgConfig()`. `db/seed.mjs` and `tests/isolation.test.mjs` use `testPgConfig()`. `src/lib/db.ts` picks `testPgConfig()` when `process.env.TEST_RUN === "1"`, which `test:daily` and `test:unit` set (e.g. `TEST_RUN=1 tsx ...`). `scripts/migrate.mjs` takes `--test` to migrate the local test database; add `"db:migrate:test": "node scripts/migrate.mjs --test"` and run it before every `db:migrate` that targets Supabase.

- [ ] **Step 5: Run** `npx tsx --test tests/pg-config.test.ts && npm run test:daily && npm run test:isolation`. Expected: all pass, `All isolation checks passed`. Then set `TEST_DATABASE_URL` to a remote URL and run `npm run test:daily`; expected: it refuses before any query.
- [ ] **Step 5b: Switch `.env.local` to Supabase** (after personal task 2): `DATABASE_URL` = the Supabase pooler URL, `DATABASE_CA_CERT_FILE=supabase-ca.crt`, `TEST_DATABASE_URL=postgresql://localhost:5432/campaign_listening`. Run `npm run db:migrate:test && npm run db:migrate`. Expected: Supabase gets migrations 001–007.

- [ ] **Step 6: Commit** `feat: one database config with verified SSL for Supabase`

### Task 2: Operator status page `/admin`

**Files:**
- Create: `src/lib/operator.ts`, `src/app/admin/page.tsx`
- Modify: `src/middleware.ts` matcher (add `admin` to the excluded paths, so tenant subdomains never rewrite it), `.env.example` (`OPERATOR_USER_IDS=`)
- Test: `tests/operator.test.ts`

**Interfaces:**
- Consumes: `getUser()` from `src/lib/auth.ts`, `queueStatus()` from `src/lib/daily/queue.ts`, `adminQuery`
- Produces:
  - `isOperator(userId: string, env?): boolean`: true when the id is in comma-separated `OPERATOR_USER_IDS`. Outside production, `DEV_USER_ID` also counts.
  - `requireOperator(): Promise<SessionUser>`: `redirect("/login")` when signed out, `notFound()` when not an operator.
  - `getOperatorStatus(): Promise<{ runs: RunRow[]; queue: Awaited<ReturnType<typeof queueStatus>>; saved24h: { platform: string; items: number; comments: number }[]; quiet: { name_mn: string; name_en: string; items7d: number }[] }>` where `RunRow = { started_at: Date; finished_at: Date | null; complete: boolean; items_queued: number; comments_queued: number; errors: string[] }` (last 12 runs, newest first), and `quiet` = collected people with fewer than 1 item in 7 days (a sign of a spelling problem), sorted by name.

- [ ] **Step 1: Write the failing tests**
  - `isOperator`: listed id → true; unlisted → false; `DEV_USER_ID` → true when `NODE_ENV` is not production, false in production; whitespace in the list is trimmed.
  - `flags incomplete runs`: insert a `collection_run` with `complete = false, errors = '{news feed down}'` and assert `getOperatorStatus().runs[0]` has `complete: false` and that error. Delete the row afterwards.
  - `quiet people`: with the race loaded and no items, every `president-2027` person is in `quiet`.
  - `non-operator gets not found`: call `requireOperator()` with `getUser` mocked to a non-operator (use `node:test`'s `mock.module` or pass an injectable `getUser`) and assert it throws Next's not-found error (`err.digest` starts with `NEXT_HTTP_ERROR_FALLBACK;404` in Next 15).

- [ ] **Step 2: Run** `npx tsx --test tests/operator.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `src/lib/operator.ts` with the signatures above, then `src/app/admin/page.tsx` (server component, `dynamic = "force-dynamic"`):
  - a runs table: start, duration, items, comments, problems. Incomplete rows get the existing warning style from `globals.css`.
  - queue tiles: items, comments, claimed, stuck, oldest.
  - "Saved in the last 24 hours" by platform.
  - "Nobody found in 7 days" listing the quiet people, with a hint to check spellings in `db/races/*.json`.

- [ ] **Step 4: Run** the tests (expected PASS), then `curl -s -o /dev/null -w "%{http_code}" localhost:3006/admin`. Expected `200` with `DEV_USER_ID=dev-user-a`. Then set `OPERATOR_USER_IDS=someone-else` and run with `NODE_ENV=production`; expected `404` (check with `npm run build && npm start -p 3007`).

- [ ] **Step 5: Commit** `feat: operator status page`

### Task 3: Environment check `npm run check:env`

**Files:**
- Create: `src/lib/env-check.ts`, `scripts/check-env.ts`
- Modify: `package.json` (`"check:env": "tsx scripts/check-env.ts"`)
- Test: `tests/env-check.test.ts`

**Interfaces:**
- Produces: `checkEnv(env: Record<string, string | undefined>, target: "local" | "production"): { name: string; level: "ok" | "warn" | "fail"; message: string }[]`. The script reads `--file=<path>` (default `.env.local`) with `node:util` `parseEnv`, plus `--target=` (default `local`). It prints one line per check and **never prints a value**. Exit code 1 on any `fail`.

- [ ] **Step 1: Write the failing tests.** One assertion per rule:
  - **database:** fail when neither `DATABASE_URL` nor `POSTGRES_URL` is set; fail when the database is remote with no `DATABASE_CA_CERT` / `DATABASE_CA_CERT_FILE` / `DATABASE_SSL=no-verify`.
  - **secrets:** `CRON_SECRET` and `INGEST_SECRET` fail when under 16 characters or starting with `change-me`. `ACCOUNT_SALT` the same, and its ok message includes "never change".
  - **YouTube:** `YOUTUBE_API_KEY` is warn when empty ("YouTube is skipped") and fail when it does not start with `AIza`.
  - **Supabase auth:** fail when only one of `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` is set; in production both are required.
  - **production only:** fail when `DEV_USER_ID` is set, or when `OPERATOR_USER_IDS` is empty.
  - **news:** `NEWS_FEEDS` fails when any entry is not an `https://` URL.
  - **leak check:** no message contains a test secret value.

- [ ] **Step 2: Run** `npx tsx --test tests/env-check.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `checkEnv` and the script.
- [ ] **Step 4: Run** the tests (PASS) and `npm run check:env`. Expected: output listing the missing YouTube key and certificate, and no values.
- [ ] **Step 5: Commit** `feat: env check for local and production settings`

### Task 4: Labelling schedule on the Mac

**Files:**
- Create: `scripts/label-schedule.sh` (`print` | `install` | `uninstall` | `status`)
- No change to `scripts/label-with-claude.sh`: `.env.local` already points at Supabase (Task 1 step 5b), so the labeller writes to the real data.

**Interfaces:**
- Produces:
  - **Agent file:** a LaunchAgent at `~/Library/LaunchAgents/mn.campaign-listening.label.plist`, label `mn.campaign-listening.label`.
  - **What it runs:** `ProgramArguments` = the absolute path of `scripts/label-with-claude.sh`.
  - **Environment:** `PATH` (captured at install).
  - **When:** `StartCalendarInterval` at minute 45 of hours 0, 6, 12 and 18 local time.
  - **Logs:** `StandardOutPath` / `StandardErrorPath` = `~/Library/Logs/campaign-listening-label.log`.

- [ ] **Step 1:** `scripts/label-schedule.sh print > /tmp/x.plist && plutil -lint /tmp/x.plist`. Expected: `OK`. `print` changes nothing on the system.
- [ ] **Step 2:** `install` writes the plist and runs `launchctl bootstrap gui/$(id -u) <plist>`. `uninstall` runs `launchctl bootout gui/$(id -u)/mn.campaign-listening.label` and deletes the file. `status` shows `launchctl print gui/$(id -u)/mn.campaign-listening.label | grep -E "state|last exit"` and the last 20 log lines.
- [ ] **Step 3: Ask the owner before running `install`** (personal task 8). After yes: `scripts/label-schedule.sh install && scripts/label-schedule.sh status`. Expected: state shown, no error.
- [ ] **Step 4:** run one slot now with `launchctl kickstart gui/$(id -u)/mn.campaign-listening.label` and check the log for `QUEUE EMPTY` or a `SAVED` line. Note in the README that launchd runs a missed calendar slot when the Mac wakes.
- [ ] **Step 5: Commit** `feat: launchd schedule for labelling with Claude Code`

### Task 5: Go-live rollout (verification; needs personal tasks 1, 2, 5, 6, 7)

**Files:**
- Modify: `README.md` "Deploy on Vercel" (the exact steps below), `personal-tasks.md` (tick finished items)

- [ ] **Step 1: Settings.** `vercel env pull .env.production.local --environment=production`, then `npm run check:env -- --file=.env.production.local --target=production`. Expected: no `fail` lines.
- [ ] **Step 2: Database.** Already migrated in Task 1 step 5b; run `npm run db:migrate` again. Expected: nothing new to apply.
  Then:
  ```sql
  select relname from pg_class
  where relname in ('rumour','advice_note','tracked_person') and not relrowsecurity
  ```
  Expected: 0 rows.
- [ ] **Step 3: People.** `npm run race:add -- db/races/president-2027.json <owner's Supabase user id>`. Put the same id in `OPERATOR_USER_IDS` in Vercel.
- [ ] **Step 4: Deploy and check.** `git push`. Vercel builds `main`. Sign in by email link and open `/t/president-2027`. Expected: the page loads, which proves `withTenant()` works through the pooler on port 6543. Open `/admin`; expected: the operator page.
- [ ] **Step 5: First collection.** `curl -H "Authorization: Bearer $CRON_SECRET" https://<prod>/api/cron/daily`. Expected: JSON with `"complete":true`, then a new row on `/admin`.
- [ ] **Step 6: First labelling.** `./scripts/label-with-claude.sh`. Expected: `SAVED` lines or `QUEUE EMPTY`, and the "Saved in the last 24 hours" counts on `/admin` go up.
- [ ] **Step 7: Commit** `docs: go-live steps` and push.
