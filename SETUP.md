# CounselEd — SETUP

The short version. CounselEd is a static page plus one Cloudflare
Pages Function (`functions/actions.js`) that implements the
counselor's nine actions. It runs on Cloudflare's free capacity, a
Workers AI model, and a Tavily search account — all accounts you hold
yourself.

## What you need

- A Cloudflare account (free tier is enough to start).
- Wrangler, Cloudflare's command-line tool (`npm i -g wrangler`), and
  Bun (`bun.sh`) for the client build. Node 20+ also works for
  wrangler alone.
- A Tavily account (tavily.com, free tier). In Tavily's settings,
  switch **"Allow Use of Query Data" OFF** — CounselEd's terms promise
  visitors that switch is off, and the promise is only true if you set
  it.

## Steps

1. **Build the client.**

   ```sh
   bun install
   bun run build
   ```

   This produces `public/` (the page) beside `functions/` (the
   actions).

2. **Create the counters database.**

   ```sh
   wrangler d1 create counseled
   ```

   Put the returned database id in `wrangler.toml` where it says
   `REPLACE-WITH-YOUR-D1-DATABASE-ID`, then apply the schema:

   ```sh
   wrangler d1 execute counseled --remote --file d1/schema.sql
   ```

   The schema is three tables: daily counters, enum tallies, and
   per-session pacing. There is no conversation table — conversations
   live in the visitor's browser and nowhere else.

3. **Deploy once**, so the project exists for the secret step:

   ```sh
   wrangler pages deploy --project-name counseled
   ```

   The Workers AI binding (`[ai]` in `wrangler.toml`) needs no token:
   the counselor's model — `@cf/google/gemma-4-26b-a4b-it` — runs on
   your account's Workers AI free neurons. Until the D1 binding and
   the search secret are in place, the page loads and the counselor
   answers "unavailable" in its own voice rather than run uncounted.

4. **Add the search secret.** The searched answers call Tavily with
   your key, which is a Pages secret — never a file in this repo:

   ```sh
   wrangler pages secret put TAVILY_API_KEY --project-name counseled
   ```

   Paste your Tavily API key when prompted.

5. **Deploy again** and open the address wrangler prints
   (`https://counseled.pages.dev` for the original project name; your
   copy gets its own project name and address — see the note on names
   in the README).

## How the limits work

Everything scarce is capped server-side in `functions/actions.js`:
200 counselor replies a day, 30 searched answers a day (the Tavily
free tier's 1,000 credits a month, one basic search per searched
answer), a 4-second pacing gap and a 40-message session limit. The
caps are constants at the top of the file — change them in one place
if your tiers differ. When a cap is reached the counselor says so in
its own voice and closes until tomorrow; nothing ever bills quietly.

## The name

The code is Apache 2.0 — free to run, change, and build on. The name
CounselEd and the trust built under it stay with the project: if you
run your own copy, give it your own name.
