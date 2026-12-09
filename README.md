# Mood Mapping · clickable prototype

A weather report for feelings: tap how you feel, see how your city feels, find where people are happiest.
This is the **static prototype** with **fake, seeded data** for Munich and Starnberg. Source of truth for the product is the concept page
("Mood Mapping: product concept").

**Preview:** https://mood-mapping-preview.fizikaneri.workers.dev

## What's in it

- **Mood picker**: city → one of 10 preset moods → optional place type (one) and reasons (up to two) → reveal
  ("x% of people in Munich feel calm around now", today vs usual). Optional "Use my area" turns the position into an
  H3 res-8 cell **on the device**; coordinates are dropped immediately. No free text.
- **City mood heatmap**: H3 res-8 hexes coloured by a smoothed happiness index, or by the share of a single mood.
- **k-anonymity with roll-up** (default k = 10, try it in the Privacy tab or with `?k=5`): a hex shows numbers only with ≥ k
  shares; thin hexes merge (only their remainder, so nothing can be differenced) into the res-7 parent, then res-6, else stay blank
  with no number. Hatched = merged, grey hatch = not enough yet.
- **Happy places**: happiest hexes (≥ k, shrinkage score, max one per neighbourhood) and happiest place types (city level only).
  Positive rankings only; no saddest list.
- **Time filter**: presets plus hour range and weekdays; everything (map, lists, cards) follows it.
- **Live pulse** (fake): last 60 minutes at city level from a "snapshot", never per tap.
- **World view**: seeded cities, one dot per city above an unlock threshold.
- **Share cards**: 1200×630 (X / LinkedIn link), 1080×1080 (Instagram), 1080×1350 (portrait), PNG download + alt text.
- **List view** for screen readers, keyboard-friendly tabs/radios/dialogs, `prefers-reduced-motion` respected, legend uses text and patterns.

## Submissions API (MVP week 1)

The preview runs the real submission path behind a flag: open **`/?live=1`**. Without the flag the page is the
seeded-data prototype as before. The map still shows seeded data until the week-2 snapshot job exists.

| Route | What it does |
| --- | --- |
| `GET /api/config` | Public Turnstile site key, cooldown, daily cap. No secrets. |
| `GET /api/status?city=` | Is this browser in a cooldown? (re-checked on the server; nothing on the device) |
| `POST /api/mood` | `{city, cell?, mood, place_type?, reasons?≤2, turnstile_token}` |

Order of checks for `POST /api/mood`: same-origin → JSON only, ≤ 1 KB → **strict schema** (enum ids or an H3
res-8 cell within the city radius; unknown fields such as `lat`, `lng` or `comment` are rejected) → **Turnstile
Siteverify** (no `remoteip` sent) → **limiter** → **+1 on D1 counters** in one batch.

- **Limiter** (`worker/limiter.ts`, Durable Objects, EU jurisdiction): `SaltKeeper` holds one random salt per UTC
  day and deletes it at midnight; the Worker computes `HMAC(salt, IP + UA)`; 16 `Limiter` shards store only that key,
  a scope, a counter and timestamps. Rules: 1 share per city per 3 h, 6 per day, 1 per hex per day (the hex is
  stored as `HMAC(key, cell)`, never the cell id). Every row is deleted 24 h after creation (on access and by alarm).
- **D1** `mood-mapping-preview` (EU jurisdiction), schema in `migrations/0001_counters.sql`: `cities`,
  `mood_counts`, `reason_counts` (city level only), `snapshots`. Counters only; no row is a person.
- **Turnstile**: the preview uses Cloudflare's public **test keys** (always pass). **TODO(Alek):** create the real
  widget, put the site key in `wrangler.jsonc`, add the secret with `wrangler secret put TURNSTILE_SECRET_KEY`
  (secure field, never in chat) and set `TURNSTILE_TEST_MODE` to `"false"`. With a real key the Worker also checks
  hostname and action.
- Turnstile is the only external request, made only in live mode at the submit step (`challenges.cloudflare.com`, allowed in the CSP).

## Publishing (MVP week 2)

- **Snapshot job**: a Cron Trigger (`*/5 * * * *`) reads the D1 counters for the last 28 days, runs the plausibility weighting (risk-flagged shares count 0.5) and the outlier quarantine (a bucket where one mood suddenly dominates is held above ~4× its usual volume until it becomes varied again), applies the k-anonymity roll-up (res 8 → res 7 → res 6 → hidden) and writes versioned JSON to R2 (EU): `snapshots/{city}/v/{version}.json`, `pending.json`, `latest.json`. A pending snapshot is promoted to `latest` on the next run (≥ 5 min later), so the public map is always 5–10 minutes behind. Versions older than 48 h are deleted.
- **Serving**: `GET /api/snapshot/{city}` (latest, `max-age=60, stale-while-revalidate=300`, ETag/304) and `GET /api/snapshot/{city}/{version}` (immutable). Visitors never read D1; these routes only touch R2.
- **Thresholds**: a city publishes only "collecting / N more shares" until `CITY_UNLOCK` (250) shares in the window; inside a city every hex, area, hour, reason and place type needs ≥ `K_ANON` (10). Roll-up areas are published as parent hex ids, never as the thin res-8 ids.
- **Frontend**: `?live=1` reads the snapshots. A city below the threshold (or with no snapshot yet) falls back to the seeded preview data with a visible notice. Custom hour ranges are city-level only (from the k-suppressed hourly matrix); the hex map uses the fixed windows. Seeded mode is still the default.
- **Lazy map**: the entry script is ~3 kB; the app (~252 kB raw / 81 kB gzip, mostly h3-js) follows, and MapLibre + PMTiles + basemap style (~1.15 MB raw / 314 kB gzip + worker) load only after the page has rendered.
- **Offline (opt-in)**: Privacy tab → "Save for offline use" registers `/sw.js` (built from `sw/sw-template.js`). It caches the app shell, hashed assets, basemap glyphs/sprites, `/api/config` and the latest snapshot per city. It never caches tiles, mood submissions or the cooldown status. Installed (standalone) apps turn it on automatically. Turning it off unregisters the worker and deletes the caches. Because this stores data on the device, it is opt-in (TDDDG §25); have the lawyer confirm.

### Environments

`wrangler.jsonc` top level = **preview** (`mood-mapping-preview`, test Turnstile keys). `env.staging` and `env.production` are defined but their D1 databases and snapshot buckets are not created yet (placeholder ids, TODOs in the file). Always pass an env: `npm run deploy` uses `--env=""` (preview). Production fails closed until real Turnstile keys are set.

### Logging

Workers Logs (observability), invocation logs, Logpush and tail consumers are all off for the Worker (checked via the API, and pinned off in `wrangler.jsonc`). The code has no `console` calls, and the limiter only sees a salted hash. Account-level Logpush jobs could not be listed with the current token; check them in the dashboard (Analytics & Logs → Logpush) before launch.

## Cycle 3: disclosure, languages, cards, embed, accessibility

- **Daily stickiness and differencing guard**: the hex layout is fixed for the whole local day (28 full past days,
  today excluded), five disjoint time atoms keep every published slice at 0 or ≥ k, and a city-level audit stops
  subtraction between windows and totals. See [docs/DISCLOSURE.md](docs/DISCLOSURE.md).
- **DE/EN**: detected from the browser, `?lang=de|en` switch, nothing stored. German basemap labels.
- **Share cards** rendered in the Worker at `/card/{city}.png?format=x|square|portrait&lang=…`, with Open Graph
  tags on `/?city=…&lang=…`. See [docs/CARDS.md](docs/CARDS.md).
- **Embed** for local media at `/embed/{city}?lang=…`: one request, no JS, no cookies. See [docs/EMBED.md](docs/EMBED.md).
- **Accessibility**: axe (WCAG 2.2 AA) and keyboard tests in Playwright. See [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md).

## Privacy properties of the prototype

- No cookies, no localStorage/sessionStorage (tested), nothing leaves the browser.
- No third-party requests (tested): MapLibre GL, fonts (Fraunces, IBM Plex via @fontsource), glyphs, sprites and the
  **Protomaps basemap are self-hosted**. Tiles are two PMTiles extracts (Munich/Starnberg z0–13, world z0–4) in an
  **EU-jurisdiction R2 bucket**, served same-origin by a tiny Worker with HTTP Range support. Strict CSP in `public/_headers`.

## Stack

Vite + vanilla TypeScript, MapLibre GL 6, pmtiles, @protomaps/basemaps, h3-js. Cloudflare Workers static assets + R2 (EU).

```
src/config.ts      moods, place types, reasons, k, prior m
src/data.ts        deterministic fake generator (mulberry32 seed), counters only: [cell][weekday][hour][mood]
src/aggregate.ts   filtering, summaries, k-anonymity roll-up, shrinkage, happy places   (pure, unit-tested)
src/map.ts         MapLibre style from self-hosted Protomaps, hex layers, hatch patterns
src/share.ts       share-card canvas renderer
src/main.ts        UI wiring
worker/index.ts    serves /tiles/*.pmtiles from R2 with Range; everything else from static assets
```

## Run

```bash
pnpm install
scripts/fetch-tiles.sh        # needs the go-pmtiles CLI; writes public/tiles/*.pmtiles (git-ignored)
pnpm dev                      # http://localhost:5173
pnpm test                     # unit (aggregation, k-anonymity, schema) + Worker integration tests (Miniflare)
pnpm build && pnpm test:e2e   # Playwright smoke at 1440×900 and 390×844 against vite preview
BASE_URL=https://mood-mapping-preview.fizikaneri.workers.dev SHOTS_DIR=../mood-mapping-shots pnpm test:e2e   # incl. live API flow
```

Deploy: `scripts/upload-tiles.sh` (once per basemap build), then `pnpm deploy` (applies D1 migrations, then deploys; needs `CLOUDFLARE_API_TOKEN` in the environment).
CI: `.github/workflows/ci.yml` runs typecheck, unit, Worker integration and Playwright tests on every push to `main`. Deploys stay manual.

## Deliberate differences from the concept (prototype only)

- **Fake data.** The concept says "seed no fake data" for launch; this is a design prototype only.
- **World view** is in here although the concept puts it after the MVP.
- **Shrinkage prior m = 50** instead of 10: with realistic noise, m = 10 let 13-share hexes beat 400-share parks. Proposal: tune with real data or rank by a lower confidence bound.
- **Submissions appear instantly** (local to the tab) so the flow is demoable; the real app publishes snapshots every 5–15 min.
- **Share-card sizes**: 1200×630, 1080×1080 and 1080×1350 (concept lists 1080×1350 and 1600×900).
- **Map colour** uses the smoothed score, so thin hexes don't flash extreme colours.
- Snapshot cron, plausibility check and quarantine are MVP week 2. No service worker yet (manifest only).
- D1 city ids are text slugs (`munich`) instead of the concept's integers.

Not legal advice: the 24 h limiter, Turnstile and Cloudflare transfers need a lawyer's review before public launch.

Map data © OpenStreetMap contributors, basemap © Protomaps.
