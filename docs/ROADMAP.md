# Roadmap

Goal: before the 2027 presidential election, 4–5 client campaigns each log in to a private
workspace that shows, every day, what is said about their candidate and the rivals on news
sites, YouTube and Facebook, with rumours, comment tone, account warning signs and advice.

Each phase gets its own detailed plan in `docs/superpowers/plans/` when it starts, and ends with
something that works on its own. Your part is in [personal-tasks.md](../personal-tasks.md);
"Waits on" names the numbered task there.

## Where we are (2 Dec 2026)

Built and tested locally: tenant isolation (database rules), Overview / Stories / Accounts /
Person pages, `/api/ingest`, follower snapshots, collection from ikon.mn and YouTube into a
label queue, labelling by Claude Code (`/label-queue`), the 15-person presidential race.
Not live: nothing is deployed; the Supabase database is empty and cannot be reached as
configured (SSL certificate).

## Phase 1 — Go live

The app on Vercel with the Supabase database, collection every 6 hours, labelling every 6 hours
from your Mac, and a status page to see that it all runs.
Plan: [2026-12-02-phase-1-go-live.md](superpowers/plans/2026-12-02-phase-1-go-live.md).
Waits on: 1, 2, 5, 6, 7, 8.

## Phase 2 — More news, live YouTube

- Readers for Mongolian news sites without RSS (news.mn, gogo.mn, eagle.mn, montsame.mn,
  unuudur.mn, isee.mn); each checked against its robots.txt.
- Comments under news articles where the site shows them (ikon.mn, gogo.mn).
- Tune the warning-sign thresholds and name aliases on the first two weeks of real data.
Waits on: 1, 3.

## Phase 3 — Facebook

Facebook is where most of the Mongolian conversation is.
- Upload page for CSV/JSON exports (posts and comments) into the label queue.
- Follower and "talking about" snapshots for the candidates' pages (code exists; needs the token).
- Public page posts and comments through the Graph API once the app is approved.
Waits on: 9 (API) or 10 (exports), 4 (page links).

## Phase 4 — Client workspaces

- Admin screens: people, workspaces, members, invitations (no more SQL).
- One workspace per client with their own candidate; rumour register and advice editing.
- A per-client analysis skill for Claude Code: daily brief, rumour risk and coordination ratings,
  advice — own candidate only, written through `withTenant()` so the database enforces isolation.
Waits on: 4, 12.

## Phase 5 — Reports and Mongolian

- The remaining report tabs: Timeline, Who says what, Sources.
- Mongolian interface text (English kept as a switch).
- Daily brief as a printable page / PDF.
- Import of the Delgersaikhan report as history.
Waits on: 11.

## Phase 6 — Election readiness

- Alerts when a run fails or the queue grows (email or Telegram).
- Database backups checked by a restore; size watch (Supabase plan decision, task 14).
- Load and quota check for election week (more people, more videos).
- Optional domain with client subdomains (task 13).

## Rules that hold in every phase

- Rival campaigns never see each other's private data; isolation is enforced by the database.
- Ordinary people are never stored by name; account ids are scrambled before storage.
- "Warning signs", never "bot" or "fake"; claims stay "unverified" until a record says otherwise.
- Deep analysis (rumours, advice, account checks) only for a workspace's own candidate.
- No new paid service without your yes. Labelling uses your Claude subscription, not an API key.
