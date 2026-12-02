# Personal tasks

Things only you can do: accounts, keys, decisions and business steps. Claude builds the rest
(see [docs/ROADMAP.md](docs/ROADMAP.md)). Tick a box when done and tell Claude, so the work that
waits on it can start.

**Cost rule:** nothing here needs a new paid service unless it says **Paid**. Never paste a key
or password into the chat; put it in `.env.local` or in Vercel → Settings → Environment Variables.

## Now (blocks going live)

- [ ] **1. YouTube Data API key** — **Free.** No card needed; 10,000 quota units a day
  (about 1,200 are used per day for 15 people).
  1. console.cloud.google.com → create a project (e.g. "campaign-listening").
  2. APIs & Services → Library → **YouTube Data API v3** → Enable.
  3. Credentials → Create credentials → **API key** → Restrict key → API restrictions:
     YouTube Data API v3 only.
  4. Put it in `.env.local` as `YOUTUBE_API_KEY=AIza...` and in Vercel (Production).
  - Do **not** add a billing account; the free quota is enough. If a page asks for one, stop and ask Claude.

- [ ] **2. Supabase SSL certificate** — **Free.** The database connection fails without it
  (checked 2 Dec: "self-signed certificate in certificate chain").
  Supabase dashboard → Project Settings → Database → **SSL Configuration** → Download certificate.
  Save the file in the project folder as `supabase-ca.crt` (it is git-ignored) and tell Claude.
  Claude then points your laptop at Supabase too, so local and production share the same data
  (tests keep using the local database, so they never touch real data).

- [ ] **3. Check the candidate spellings** in [db/races/president-2027.json](db/races/president-2027.json).
  Every Cyrillic name and initial (especially Л.Гантөмөр, О.Цогтгэрэл, Д.Одхүү), and any other
  common spelling people use (Latin, with initial). Replace Т.Доржханд if he is not eligible.

- [ ] **4. Which candidates are your clients?** For each: their name from the list (or a new
  person), their official **Facebook page** link and **YouTube channel** link, and the email of
  each person on their team who should log in, with their role (owner / analyst / viewer).

- [ ] **5. Vercel production settings** — Vercel → project → Settings → Environment Variables
  (Production). Claude will run `npm run check:env` to confirm them once Phase 1 is built.
  - `CRON_SECRET`, `INGEST_SECRET`: long random text (Claude can generate them).
  - `ACCOUNT_SALT`: long random text. **Set once, never change** (accounts would lose their history).
  - `YOUTUBE_API_KEY` (task 1), and the certificate (task 2).
  - The Supabase variables are already there from the Supabase integration.
  - `DEV_USER_ID` must **not** be set in Production.

- [ ] **6. Connect GitHub to Vercel** — Vercel → project → Settings → Git → connect
  `enkhjinshde/campaign`, production branch `main`. Then every push deploys.

- [ ] **7. Supabase Auth** — Authentication → URL Configuration: Site URL = your Vercel
  production URL; add `<that URL>/auth/callback` **and** `http://localhost:3006/auth/callback`
  to Redirect URLs (your laptop uses the same database and logins). Sign-in is by email link.

- [ ] **8. Allow the labelling schedule on your Mac** — say yes when Claude asks to install it.
  It runs Claude Code every 6 hours with your **Claude subscription (already paid, no extra cost)**.
  The Mac must be on (or wake) for it to run; while it is off, items wait in the queue.

## Soon (weeks; start early because of waiting time)

- [ ] **9. Meta developer app for Facebook** — **Free, but needs app review (days to weeks).**
  developers.facebook.com → My Apps → Create App (Business) → add the
  **Page Public Content Access** feature → submit for review (Claude can draft the use-case text).
  Without it, Facebook data can only come from exports (task 10).

- [ ] **10. Facebook / TikTok exports** — if you or a client already use a monitoring tool
  (Fanpage Karma, Meltwater ...), export posts and comments as CSV and send them; Claude builds the
  upload. **Only if you already pay for a tool — do not buy one for this.**

- [ ] **11. Delgersaikhan report files** — the October report data, if you want it imported as history.

- [ ] **12. Tell each client you serve several campaigns** — agreed in the original plan; put it
  in the contract or a message before signing.

## Later (decisions)

- [ ] **13. Domain** — optional. A domain like `yourapp.mn` with wildcard subdomains
  (`client.yourapp.mn`). **Paid** (yearly domain fee). Without it, links are `/t/<client>`.
- [ ] **14. Supabase plan** — the Free plan has size limits. When the dashboard shows the database
  getting full, decide whether to upgrade. **Paid** if upgraded; Claude will warn you first.

## Done

- [x] Vercel Pro account, Supabase project linked to Vercel.
- [x] GitHub repository `enkhjinshde/campaign`.
- [x] Presidential race list given (2 Dec).
