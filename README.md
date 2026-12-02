# Campaign Listening

Multi-tenant social listening for campaigns. Each campaign is a tenant with a private
workspace; public data is collected once and shared.

## Run it locally

```bash
cp .env.example .env.local        # set DATABASE_URL; keep DEV_USER_ID=dev-user-a
npm install
export $(grep -v '^#' .env.local | xargs)
npm run db:setup                  # creates tables, isolation rules and demo data
npm run test:isolation            # must print "All isolation checks passed"
npm run dev                       # http://localhost:3006
```

The demo data has two rival campaigns, `demo-a` and `demo-b`. `DEV_USER_ID=dev-user-a`
signs you in to the first; change it to `dev-user-b` to see the second.

## How the data is split

| Shared pool (everyone can read) | Private (one tenant only) |
|---|---|
| `person`, `channel`, `snapshot` | `tracked_person` (own candidate + opponents) |
| `item`, `mention` (tone per person), `story` (items grouped by title) |
| `comment`, `comment_mention`, `account` (scrambled id, no names) | | `rumour`, `advice_note`, `analysis_run` |

- Isolation is enforced by Postgres row-level security in `db/002_rls.sql`.
- Pages read through `withTenant()` in `src/lib/db.ts`, which switches to a restricted
  database role and sets the tenant for that one transaction.
- `adminQuery()` skips isolation. It is only for membership checks and the collectors.
- Rule for rivals: rumours and advice can be stored only about a tenant's own candidate.
  The database rejects them for an opponent.

## Pages

- `/t/<slug>` Overview: everyone tracked, compared.
- `/t/<slug>/stories` Stories: the campaign's own candidate. Rumours, news, blogs, posts and
  tweets with positive / negative / total, grouped by title, plus the days new rumours
  started for every tracked person.
- `/t/<slug>/accounts` Accounts: who is writing about the own candidate. What the comments do,
  warning signs per account, copied text, accounts that take sides, named sources.
- `/t/<slug>/p/<id>` One person. Full detail for the own candidate, public comparison for opponents.

Grouping: every `item` points to a `story` (`item.story_id`). Items that say the same thing
share one story. `story.is_rumour` marks a claim going around; `story.status` records whether
a record has confirmed or disproved it.

## Sending data in

`POST /api/ingest` with `Authorization: Bearer $INGEST_SECRET` stores posts, every comment
that could be read, and the accounts behind them. Up to 500 items per request; a batch is
saved whole or not at all, and re-sending the same batch does not duplicate comments.

```json
{ "items": [{
  "platform": "facebook", "kind": "post", "url": "https://...",
  "author": { "id": "page-123", "name": "Some Page", "public": true, "type": "page" },
  "text": "original text", "summary_en": "short English summary",
  "published_at": "2026-11-10T03:00:00Z", "reactions": 120, "comments_listed": 40,
  "story": { "title": "Claim: ...", "is_rumour": true, "status": "unverified" },
  "mentions": [{ "person_id": "<uuid>", "sentiment": "negative", "topic": "..." }],
  "comments": [{
    "author": { "id": "user-777", "profile": { "joined_at": "2026-05-01", "followers": 128, "total_posts": 12100 } },
    "text": "...", "published_at": "2026-11-10T04:00:00Z", "likes": 3,
    "label": "general_criticism",
    "mentions": [{ "person_id": "<uuid>", "sentiment": "negative" }]
  }]
}] }
```

- `author.id` is scrambled with `ACCOUNT_SALT` before storage. A name is kept only when
  `public` is true; the database rejects a name on a private account.
- `comments_listed` is how many the platform lists, so pages can show "read X of Y".
- Story grouping, in order: a `story.id` you give; a `story.title` (reuses a near-identical
  title, else creates it); the same text as an item already in a story; text that closely
  matches a story title. Anything else stays ungrouped and is shown as such. Grouping items
  that say the same thing in different words is the analysis run's job: it should send
  `story.title` or `story.id`.

## Account warning signs

Seven signs, computed in the database (`account_signals` view): repeats its own text (3+),
shares a text with 2+ other accounts, 4+ items within ten minutes, always one side (5+ items),
joined in the last year, over 50 posts a day, under 50 followers. The last three need profile
readings, which Facebook rarely shows. Texts shorter than five words are never fingerprinted.

## Add a real campaign

1. Insert the people into `person`, and their pages into `channel`
   (`platform`, `external_id` = Facebook page id or YouTube channel id).
2. Insert a `tenant`, then `tracked_person` rows: one `subject`, the rest `opponent`.
3. Invite the user in Supabase Auth, then insert a `membership` row with their user id.

## Daily run (YouTube and news sites)

Two steps: **collection** is automatic code; **labelling** is done by Claude Code with your
Claude subscription (no AI API key, no per-token bill).

**1. Collect** (`src/lib/daily/run.ts`): every 6 hours via `/api/cron/daily`, or `npm run daily`.
News: RSS feeds in `NEWS_FEEDS` (default ikon.mn), kept when an article names a tracked person.
YouTube (needs `YOUTUBE_API_KEY`): searches for the tracked people (5 per search), uploads from
their channels in `channel`, every comment and reply, and new comments on videos of the last
3 days. Everything goes into `label_queue`; nothing already saved or queued is added twice.
Account ids are scrambled before they enter the queue; only public publishers keep a name
(news outlets, YouTube channels with 1,000+ subscribers or a tracked person's own channel).

**2. Label** (`.claude/skills/label-queue`): in Claude Code type `/label-queue`, or run
`./scripts/label-with-claude.sh` (unattended, `claude -p`). The session repeats:
`npm run queue:next` (claims up to 10 items and 300 comments, writes `.label-work/<id>.json`
with the rules, people and recent stories) -> labels -> `npm run queue:save -- <answers>`.
Save checks the answers, stores them through `ingest()`, keeps comments that did not fit in
the batch queued, and remembers items judged not about anyone so they are not labelled again.

```bash
npm run daily -- --dry-run          # what would be collected; nothing queued
npm run daily                       # collect into the queue
npm run queue:status                # what is waiting
./scripts/label-with-claude.sh      # label it all, unattended
npm run test:daily                  # tests (real database, no keys)
```

To label on a schedule, add to `crontab -e` (your Mac must be on):
`45 */6 * * * /full/path/to/scripts/label-with-claude.sh >> /tmp/label-queue.log 2>&1`

In production the collection cron writes to the production database, so run the labeller
with `DATABASE_URL` pointing there (the Supabase pooler URL).

Names are matched with case endings allowed (Хүрэлсүх, Хүрэлсүхийн, Хүрэлсүхэд) and with or
without a space after an initial. List common given names only with their initial
(Ж.Энхбаяр); add a bare name to `aliases` only when it is distinctive. The people of the
presidential race are in `db/races/president-2027.json`; load or update them with
`npm run race:add -- db/races/president-2027.json`.

## Deploy on Vercel

- Set the variables from `.env.example`. Do not set `DEV_USER_ID` in production.
- `vercel.json` calls `/api/cron/snapshot` at 01:00 and 13:00 UTC (09:00 and 21:00 Ulaanbaatar).
- For subdomains, add a wildcard domain and set `ROOT_DOMAIN`. Without it the app uses `/t/<slug>`.
- With Supabase, use the pooler connection string in transaction mode.

## Not built yet

- Collectors for Facebook, X and TikTok. YouTube and news sites are collected by the daily run.
- Comments on news sites (only the articles are read).
- News sites without an RSS feed (news.mn, gogo.mn, eagle.mn ...) need their own reader.
- Screens for adding people, tenants and members (use SQL for now).
- The remaining report tabs: timeline, who says what, account signals, sources.
- Mongolian interface text.

The Facebook fields in the snapshot job (`fan_count`, `followers_count`,
`talking_about_count`) have not been run against the live API. Check them against
Meta's current docs once the app has Page Public Content Access.
