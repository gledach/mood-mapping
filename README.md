# Mood Mapping

**A weather report for feelings.** Tap how you feel, see how your city feels, find where people are happiest, without
accounts, cookies or tracking. Open source (MIT), privacy by design, runs on **Cloudflare's free plan**.

<p align="center">
  <a href="https://moodmap.apsolut.dev"><img src="docs/screenshots/hero-heatmap.webp" alt="Mood Mapping app showing the whole Munich mood heatmap: H3 hexes coloured from blue (low happiness) to yellow (high) across the city, with the header, the live pulse line and the Happiness index legend" width="100%"></a>
</p>

<table>
  <tr>
    <td width="50%" align="center"><a href="https://moodmap.apsolut.dev"><img src="docs/screenshots/picker.webp" alt="Mood picker: ‘How do you feel right now?’ with a grid of 10 moods, Joyful to Low, Calm selected" width="420"></a></td>
    <td width="50%" align="center"><a href="https://moodmap.apsolut.dev"><img src="docs/screenshots/share-card.webp" alt="Share card: ‘Munich feels mostly content’, happiness index 59, mood breakdown bar and a dotted hex map, labelled demo data" width="420"></a></td>
  </tr>
  <tr>
    <td width="50%" align="center"><a href="https://moodmap.apsolut.dev"><img src="docs/screenshots/happy-places.webp" alt="Happy places list: Happiest areas in Munich, led by Around Olympiapark and Around Englischer Garten with a happiness index of 67" width="420"></a></td>
    <td width="50%" align="center"><a href="https://moodmap.apsolut.dev"><img src="docs/screenshots/mobile.webp" alt="Mobile view: Mood Mapping header with city switcher (Munich, Starnberg, World), live pulse line and the Munich hex heatmap with the legend" width="420"></a></td>
  </tr>
</table>

**Live demo:** https://moodmap.apsolut.dev (also https://mood-mapping-demo.fizikaneri.workers.dev), seeded, fake data for Munich and Starnberg

> **This repository is a demo.** The default build shows **synthetic data generated in your browser**; nothing you tap is
> sent anywhere. The full product (submissions API, Turnstile, limiter, D1 counters, snapshot cron) is in the code
> under `env.live` but is switched off in the default deployment. Source of truth for the product idea is the concept
> page "Mood Mapping: product concept". Not legal advice: running live mode with real people's moods needs your own GDPR,
> ePrivacy and TDDDG §25 review (the 24 h limiter, Turnstile and Cloudflare transfers in particular).

## What's in it

- **Mood picker**: city → one of 10 preset moods → optional place type (one) and reasons (up to two) → reveal
  ("x% of people in Munich feel calm around now", today vs usual). Optional "Use my area" turns the position into an
  H3 res-8 cell **on the device**; coordinates are dropped immediately. No free text.
- **City mood heatmap**: H3 res-8 hexes coloured by a smoothed happiness index, or by the share of a single mood.
- **k-anonymity with roll-up** (default k = 10, try it in the Privacy tab or with `?k=5`): a hex shows numbers only with ≥ k
  shares; thin hexes merge (only their remainder, so nothing can be differenced) into the res-7 parent, then res-6, else stay blank
  with no number. Hatched = merged, grey hatch = not enough yet. See [docs/DISCLOSURE.md](docs/DISCLOSURE.md).
- **Happy places**: happiest hexes (≥ k, shrinkage score, max one per neighbourhood) and happiest place types (city level only).
  Positive rankings only; no saddest list.
- **Time filter**: presets plus hour range and weekdays; everything (map, lists, cards) follows it.
- **World view**, **DE/EN** (browser language, `?lang=`, nothing stored), **share cards** (1200×630, 1080×1080, 1080×1350,
  PNG download + alt text, link previews), **embeds** for local media, **opt-in offline mode**.
- **Accessible**: list view for screen readers, keyboard-friendly tabs/radios/dialogs, `prefers-reduced-motion`, axe (WCAG 2.2 AA) in CI.
  See [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md).

## How the demo fits the free plan

Cloudflare's free Workers plan allows 100,000 Worker requests per day and **10 ms CPU per request**. Static asset requests are free and
unlimited, and do not invoke a Worker. The default config (`wrangler.jsonc`) therefore:

- serves the whole app, every share card (PNG), link-preview page and embed as **static assets**, rendered at build time
  by `scripts/build-static.ts` (no runtime rendering);
- sets `assets.run_worker_first = ["/tiles/*"]`: **only** the basemap goes through the Worker (`worker/demo.ts`, ~40 lines), which
  does HTTP Range reads from an EU R2 bucket (static assets have no Range support, PMTiles needs it);
- has no API, no D1, no Durable Objects, no cron, no secrets.

Measured CPU for the tile Worker: see [docs/DEMO-MODE.md](docs/DEMO-MODE.md).

## Deploy your own on Cloudflare (free plan)

You need a free Cloudflare account, Node 24+ and pnpm 10 (`corepack enable`). R2 has a free tier (10 GB) but requires a payment
method on file when you enable it.

```bash
# 1. Fork gledach/mood-mapping on GitHub, then clone your fork
git clone https://github.com/<you>/mood-mapping && cd mood-mapping
pnpm install

# 2. Log in to Cloudflare (opens a browser)
pnpm exec wrangler login

# 3. Basemap extracts: Munich + Starnberg z0-13 (~14 MB) and the world z0-4 (~6 MB), from the Protomaps daily build
pnpm tiles:fetch            # downloads the go-pmtiles CLI on Linux/macOS if needed (Windows: Git Bash/WSL + pmtiles.exe)

# 4. Create the EU R2 bucket and upload the tiles (bucket name: mood-mapping-tiles, see wrangler.jsonc)
pnpm tiles:upload           # = wrangler r2 bucket create mood-mapping-tiles --jurisdiction eu + two object puts

# 5. Build and deploy. SITE_URL is the public origin: used for Open Graph images and embed links.
#    On first deploy you don't know your workers.dev URL yet: deploy once with a guess, read the URL wrangler prints, deploy again.
SITE_URL=https://mood-mapping-demo.<your-subdomain>.workers.dev pnpm run deploy
#    (PowerShell:  $env:SITE_URL="https://..."; pnpm run deploy)
```

`pnpm run deploy` = `vite build` + `scripts/build-static.ts` (cards, share pages, embeds) + `wrangler deploy`. Change the Worker name in
`wrangler.jsonc` (`name`) if you like.

**Custom domain.** This repository's `wrangler.jsonc` attaches `moodmap.apsolut.dev` (the `apsolut.dev` zone is on the same
Cloudflare account; Cloudflare creates the DNS record and certificate). **Forks: delete the `routes` line** (and `workers_dev`)
or replace the hostname with your own domain, which must be a zone on your Cloudflare account. Custom domains on Workers are free.

**Automatic deploys: Cloudflare Workers Builds (git integration).** No GitHub secrets needed; GitHub Actions only runs the tests.
One-time setup in the Cloudflare dashboard (it needs a browser login and a GitHub authorization, so it can't be done from a script):

1. **Workers & Pages** → select the Worker **`mood-mapping-demo`** → **Settings** → **Builds** → **Connect**.
2. Choose **GitHub**. If asked, authorize the *Cloudflare Workers and Pages* GitHub app, and make sure it is installed on the
   **gledach** organization with access to `gledach/mood-mapping` (GitHub → organization settings → GitHub Apps).
3. Select the repository **`gledach/mood-mapping`** and set:
   - **Production branch:** `main`
   - **Root directory:** `/` (repository root)
   - **Build command:** `pnpm install --frozen-lockfile && pnpm build`
   - **Deploy command:** `npx wrangler deploy`
   - **Build variables:** `SITE_URL` = `https://moodmap.apsolut.dev` (absolute Open Graph and embed links).
     Optional: `EMBED_FRAME_ANCESTORS` (see [docs/EMBED.md](docs/EMBED.md)).
   - Build cache: on (pnpm store).
   - Non-production branch builds (Previews): off, unless you want preview URLs for branches.
4. **Save**. Every push to `main` now builds and deploys the demo. Build logs: Worker → **Deployments** → **View build history**.

The basemap tiles are not part of the build: upload them once with `pnpm tiles:fetch && pnpm tiles:upload` (steps 3–4 above).

Check it worked: open the URL; the map shows hexes over Munich; `curl -I https://<your-url>/tiles/region.pmtiles -H 'Range: bytes=0-15'` returns `206`.

### Live mode (paid plan, optional)

```bash
pnpm exec wrangler r2 bucket create mood-mapping-snapshots --jurisdiction eu
pnpm deploy:live            # builds with --mode live, applies D1 migrations, deploys env.live (D1 is provisioned on first deploy)
pnpm exec wrangler secret put TURNSTILE_SECRET_KEY --env live   # and set a real TURNSTILE_SITE_KEY + TURNSTILE_TEST_MODE "false"
```

Then open `/?live=1`. Run the live end-to-end tests with `BASE_URL=https://… LIVE_E2E=1 pnpm test:e2e`. Read the legal note above first.

## Live mode: submissions API (MVP week 1)

Live mode is the real product and **is not part of the default demo deployment**. It lives in `wrangler.jsonc` under
`env.live` and needs the Workers **paid** plan. Build it with `pnpm build:live` (sets `__LIVE__`) and open **`/?live=1`**.
The demo build ignores `?live=1` and never calls an API.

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
- **D1** `mood-mapping-live` (EU jurisdiction), schema in `migrations/0001_counters.sql`: `cities`,
  `mood_counts`, `reason_counts` (city level only), `snapshots`. Counters only; no row is a person.
- **Turnstile**: `env.live` ships Cloudflare's public **test keys** (always pass). For real use create your own
  widget, put the site key in `wrangler.jsonc`, add the secret with `wrangler secret put TURNSTILE_SECRET_KEY --env live`
  and set `TURNSTILE_TEST_MODE` to `"false"`. With a real key the Worker also checks
  hostname and action.
- Turnstile is the only external request, made only in live mode at the submit step (`challenges.cloudflare.com`, allowed in the CSP).

## Publishing (MVP week 2)

- **Snapshot job**: a Cron Trigger (`*/5 * * * *`) reads the D1 counters for the last 28 days, runs the plausibility weighting (risk-flagged shares count 0.5) and the outlier quarantine (a bucket where one mood suddenly dominates is held above ~4× its usual volume until it becomes varied again), applies the k-anonymity roll-up (res 8 → res 7 → res 6 → hidden) and writes versioned JSON to R2 (EU): `snapshots/{city}/v/{version}.json`, `pending.json`, `latest.json`. A pending snapshot is promoted to `latest` on the next run (≥ 5 min later), so the public map is always 5–10 minutes behind. Versions older than 48 h are deleted.
- **Serving**: `GET /api/snapshot/{city}` (latest, `max-age=60, stale-while-revalidate=300`, ETag/304) and `GET /api/snapshot/{city}/{version}` (immutable). Visitors never read D1; these routes only touch R2.
- **Thresholds**: a city publishes only "collecting / N more shares" until `CITY_UNLOCK` (250) shares in the window; inside a city every hex, area, hour, reason and place type needs ≥ `K_ANON` (10). Roll-up areas are published as parent hex ids, never as the thin res-8 ids.
- **Frontend**: Live mode (`?live=1`) reads the snapshots. A city below the threshold (or with no snapshot yet) falls back to the seeded preview data with a visible notice. Custom hour ranges are city-level only (from the k-suppressed hourly matrix); the hex map uses the fixed windows. The demo build is seeded-only.
- **Lazy map**: the entry script is ~3 kB; the app (~252 kB raw / 81 kB gzip, mostly h3-js) follows, and MapLibre + PMTiles + basemap style (~1.15 MB raw / 314 kB gzip + worker) load only after the page has rendered.
- **Offline (opt-in)**: Privacy tab → "Save for offline use" registers `/sw.js` (built from `sw/sw-template.js`). It caches the app shell, hashed assets, basemap glyphs/sprites, `/api/config` and the latest snapshot per city. It never caches tiles, mood submissions or the cooldown status. Installed (standalone) apps turn it on automatically. Turning it off unregisters the worker and deletes the caches. Because this stores data on the device, it is opt-in (TDDDG §25); have the lawyer confirm.

### Environments

`wrangler.jsonc` top level is the **demo** (free plan). `env.live` is the full product. For staging and production copy the
`live` block under new names (own D1, DO and R2 in the EU jurisdiction); the D1 `database_id` is filled in by wrangler on first deploy.
Production fails closed until real Turnstile keys are set.

### Logging

Workers Logs (observability), invocation logs and Logpush are pinned off in `wrangler.jsonc`. The code has no `console` calls, and the limiter only sees a salted hash. If you run live mode, also check your account-level Logpush jobs and tail consumers in the dashboard (Analytics & Logs → Logpush).

## Disclosure, languages, cards, embed, accessibility, languages, cards, embed, accessibility

- **Daily stickiness and differencing guard**: the hex layout is fixed for the whole local day (28 full past days,
  today excluded), five disjoint time atoms keep every published slice at 0 or ≥ k, and a city-level audit stops
  subtraction between windows and totals. See [docs/DISCLOSURE.md](docs/DISCLOSURE.md).
- **DE/EN**: detected from the browser, `?lang=de|en` switch, nothing stored. German basemap labels.
- **Share cards** rendered in the live Worker at `/card/{city}.png?format=x|square|portrait&lang=…`, with Open Graph
  tags on `/?city=…&lang=…`. See [docs/CARDS.md](docs/CARDS.md).
- **Embed** for local media at `/embed/{city}?lang=…` (demo: static `/embed/{city}/` and `/embed/{city}/de/`): one request, no JS, no cookies. See [docs/EMBED.md](docs/EMBED.md).
- **Accessibility**: axe (WCAG 2.2 AA) and keyboard tests in Playwright. See [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md).

## Stack

Vite + vanilla TypeScript, MapLibre GL 6, pmtiles, @protomaps/basemaps, h3-js. Cloudflare Workers static assets + R2 (EU);
live mode adds D1, Durable Objects, Cron Triggers and Turnstile.

```
src/config.ts      moods, place types, reasons, k, prior m
src/data.ts        deterministic fake generator (mulberry32 seed), counters only: [cell][weekday][hour][mood]
src/aggregate.ts   filtering, summaries, k-anonymity roll-up, shrinkage, happy places   (pure, unit-tested)
src/map.ts         MapLibre style from self-hosted Protomaps, hex layers, hatch patterns
src/share.ts       client-side share-card canvas renderer
src/app.ts         UI wiring;  src/i18n.ts  DE/EN
worker/demo.ts     the demo Worker: /tiles/* range reads from R2, nothing else
worker/index.ts    the live Worker: API, limiter, snapshots, cards, embeds (env.live)
scripts/build-static.ts   build-time cards, share pages, embeds, Open Graph tags
```

## Develop

```bash
pnpm install
pnpm tiles:fetch               # basemap extracts into public/tiles (git-ignored)
pnpm dev                       # http://localhost:5173
pnpm typecheck && pnpm test    # unit tests + Worker integration tests (Miniflare, env.live)
pnpm build && pnpm test:e2e    # Playwright at 1440×900 and 390×844 against vite preview (demo build)
BASE_URL=https://your-demo-url SHOTS_DIR=./shots pnpm test:e2e   # the same against a deployed demo, with screenshots
```

CI (`.github/workflows/ci.yml`) runs a gitleaks scan of the full history, typecheck, unit, Worker and Playwright tests on every push.
See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and [docs/](docs/).

## Privacy properties

- No cookies, no localStorage/sessionStorage (tested), nothing leaves the browser in the demo.
- No third-party requests (tested): MapLibre GL, fonts, glyphs, sprites and the **Protomaps basemap are self-hosted**; tiles come
  from your own EU R2 bucket via the tile Worker. Strict CSP in the generated `_headers` (see `scripts/headers.ts`).

## Deliberate differences from the concept

- **Fake data** in the demo. The concept says "seed no fake data" for launch; production starts empty ("collecting").
- **World view** is in here although the concept puts it after the MVP.
- **Shrinkage prior m = 50** instead of 10: with realistic noise, m = 10 let 13-share hexes beat 400-share parks.
- **Submissions appear instantly** (local to the tab) so the flow is demoable; the real app publishes snapshots every 5–15 min.
- **Map colour** uses the smoothed score, so thin hexes don't flash extreme colours.
- D1 city ids are text slugs (`munich`) instead of the concept's integers.

## Licence and credits

MIT © 2026 Aleksandar Perisic / gledach: see [LICENSE](LICENSE).
Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL), basemap by [Protomaps](https://protomaps.com).
Fonts (Fraunces, IBM Plex, Noto Sans) under the SIL Open Font License. Full list: [NOTICE.md](NOTICE.md).
