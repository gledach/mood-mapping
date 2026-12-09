# Mood Mapping · MVP plan (about 3 weeks)

Status: proposal, 9 Dec 2026. Source of truth for the product: the concept page
[Mood Mapping: product concept](https://cursor.com/canvas/store-ad16bb93-0a2b-4697-8b02-5c6f925ab025/49cbf7fa-8d5b-4a45-be85-8c6cbc2054c3).
Starting point: the clickable prototype at <https://mood-mapping-preview.fizikaneri.workers.dev> (commit `b3c669a`).
Not legal advice.

**Goal of the MVP:** a real person in Munich or Starnberg can tap a mood in under ten seconds, the tap becomes +1 on an
aggregate counter, and a public map shows that aggregate, with k = 10 and roll-up, from cached snapshots. Nothing
identifies a person, and nothing the page loads comes from a third party.

## What the prototype taught us

| Finding | Consequence for the MVP |
| --- | --- |
| The aggregation and k-roll-up logic (`src/aggregate.ts`) is pure, unit-tested (14 tests), and used by every view. | Reuse it unchanged in the snapshot job. Add tests, don't rewrite. |
| Workers static assets ignore HTTP Range, which the PMTiles client needs. | The small Worker (`worker/index.ts`) serves tiles from R2 (EU) with Range support. Keep this for the MVP. |
| The concept's prior weight m = 10 let a 13-share hex outrank parks with hundreds of shares. | Decision 1 below. The prototype uses m = 50. |
| MapLibre GL plus h3-js ship in one 378 KB (gzip) JS bundle, most of it the map. | Lazy-load MapLibre after the page shell renders, and defer h3 to the opt-in "Use my area" flow. |
| The prototype writes no cookies or storage, and the tests check this. | Keep those checks in CI and apply them to the real app. |
| The prototype's UI is English only, and its map labels use only the Latin-script glyphs. | Add DE/EN (sections below). |

## Timeline (solo developer plus AI, estimates)

Buffer: about 2 days across the three weeks for review rounds, device testing and surprises. If something slips,
cut in this order: world view, dark mode, portrait cards, embeds polish.

| Week | Days | Build | Done when |
| --- | --- | --- | --- |
| **1 · Take submissions** | 1 | Create the EU-jurisdiction resources: D1, the limiter Durable Object, the snapshots R2 bucket. Set Cloudflare logging to the minimum. Set up CI (typecheck, vitest, Playwright, Lighthouse budget). | Resources exist in the EU jurisdiction; CI runs on every push |
| | 1.5 | `POST /api/mood`: validate the city, res-8 cell, mood, place type and reasons against the static lists. Write counters with an upsert. Verify the Turnstile token server-side. | A tap writes +1 on a counter; invalid input is rejected |
| | 1.5 | Limiter Durable Object: daily salt rotation, salted hash, ~1 mood per 3 h per city, a daily cap, at most one vote per hex per day, deletion within 24 h. | Limits work; state is gone within 24 h (tested with time travel) |
| | 1 | Connect the picker: Turnstile widget, soft cooldown in the UI, and a reload that re-checks with the server (no device storage). | End-to-end submit on staging |
| **2 · Publish aggregates** | 1.5 | Snapshot cron every 5–15 min. It reuses the prototype's k-anonymity roll-up (res 8 → 7 → 6 → city), shrinkage and happy-places ranking, then writes JSON per city to R2. The page reads through the edge cache with a short TTL. | The map renders aggregates computed on the server; thin hexes roll up |
| | 0.5 | Plausibility check: compare the chosen city with the coarse country or city from `request.cf`. Raise a risk score; never hard-reject. | Mismatches are flagged, not blocked |
| | 1 | Outlier quarantine: compare a cell's new moods with its usual pattern. Hold spikes in a quarantine bucket until enough varied contributions arrive. | A scripted spike doesn't change the published snapshot |
| | 1 | Today vs usual, hour and weekday snapshots at city level, and the live pulse from the snapshot. | Time filter and pulse use real data |
| | 1 | Frontend hardening: lazy map, offline PWA, code-splitting h3, performance budget. | Lighthouse mobile performance ≥ 90 on a mid-range phone |
| **3 · Launch-ready** | 1 | i18n DE/EN for all UI text, alt text, manifest and share cards. | Every string comes from a message catalog; language switch works without storage, or only on explicit choice |
| | 0.5 | Share-card rendering on the server (PNG in R2), 3 sizes, with alt text. | Stable card URLs with OG and Twitter meta tags |
| | 0.5 | Embed widget (iframe) with a city's mood card. | A test page frames `/embed/:city`; the main site can't be framed |
| | 1 | Impressum and privacy policy (DE/EN), short DPIA draft, terms with the minimum age. | Texts are published and sent for lawyer review |
| | 1 | Accessibility pass (keyboard, screen reader, contrast), analytics-free metrics, Starnberg beta, Munich soft launch. | Beta testers submit; cold-start progress shows correctly |

**Out of MVP (as in the concept):** accounts, diary, API, insights dashboard, named venues, free text.

## Backend

```
Browser PWA ──POST /api/mood──▶ Worker API ──limit check──▶ Limiter (Durable Object, EU, ≤ 24 h)
                                   │
                                   ├──Turnstile siteverify (Cloudflare)
                                   └──+1 counter──▶ D1 (EU jurisdiction)
                                                      │
Cron every 5–15 min ──▶ aggregator (roll-up, k, shrinkage, quarantine) ──▶ R2 snapshots (EU) ──▶ edge cache ──▶ PWA
Self-hosted PMTiles (EU R2) ──▶ /tiles/* Worker ──▶ PWA
```

- **Worker API**
  - `POST /api/mood` body: `{city, cell?, mood, place_type?, reasons?: []≤2, turnstile_token}`. There are never coordinates.
  - Steps:
    1. Validate every field against the preset lists.
    2. Verify the Turnstile token.
    3. Check the limiter.
    4. Upsert `mood_counts` and, when reasons are present, `reason_counts`. Use the data model from the concept.
    5. Return `ok` plus `next_allowed_at` for the cooldown.
  - Responses use `Cache-Control: no-store`. No request bodies are logged.
- **Turnstile**
  - Invisible widget on submit. The Worker calls siteverify and rejects an invalid or reused token.
  - The site key is public; the secret goes in a Worker secret set through the secure field, never in chat.
  - The page loads the widget from `challenges.cloudflare.com`, which is Cloudflare itself. That is the one exception to
    "no external requests", and it happens only when the user submits. Flag this for the lawyer.
- **Salted-hash 24 h limiter (Durable Object, EU jurisdiction)**
  - One object per shard of the hash. The salt is stored inside the object and rotates daily, so old hashes can't be re-derived.
  - Key = `HMAC(daily_salt, IP + user-agent)` computed in the Worker. Only the hash is passed to the object.
  - Rules (concept):
    - About 1 mood per 3 hours per city per hash, plus a daily cap.
    - Influence cap: at most one vote per hex per day.
    - Limits are loose, because offices and mobile carriers share IPs.
  - Storage: the hash, counters and `expires_at`. An alarm deletes expired rows and at most every 24 h old salts.
  - Test: advance time and assert the object is empty.
- **D1 aggregate counters (EU)**
  - `cities`, `mood_counts (city, cell, hour_local, mood, place_type, n)` and `reason_counts`, as in the concept.
  - Counters only: no per-person rows and no timestamps finer than the hour.
  - Hourly buckets are kept for 13 months, then rolled up to daily (concept proposal, to confirm).
  - If write volume grows, buffer in a per-city Durable Object and flush in batches. Not needed at launch.
- **Snapshot job**
  - Cron Trigger every 10 min (tunable 5–15).
  - Per city and window (live = last 60 min, today, week), it reads the counters and computes:
    - per-cell mood sums;
    - the k-anonymity roll-up with the hidden-day rule: a cell that crossed k stays visible for the day;
    - shrinkage scores;
    - happy places by area and by place type;
    - today vs usual;
    - the city summary.
  - It publishes `snapshots/{city}/{window}.json` plus `latest.json` to R2.
  - Visitors read the snapshot through the edge cache. They never touch D1.
  - A new counter version on each publish makes the delay predictable.
- **k = 10 roll-up**
  - Already implemented and tested in `src/aggregate.ts`: res 8, then the res-7 remainder, then res 6, then city-level only.
  - The published output never includes a number below k, not even "few".
- **Outlier quarantine**
  - Compare a cell's new contributions per mood with its baseline (same weekday and hour over previous weeks).
  - If one mood spikes far above the baseline, copy the excess into `quarantine_counts`. It is released only when the
    contributions become varied or enough time passes.
  - Log only quarantine totals.
- **Infrastructure**
  - Environments: `staging` and `production`, each with its own D1, DO and R2 in the EU jurisdiction.
  - Wrangler config in the repo; secrets only through Worker secrets.
  - Observability and logging at the minimum for the Workers themselves, to avoid keeping IP addresses.

## Frontend hardening

- **Lazy map**
  - Render the page shell, picker, lists and data first. Import MapLibre and the PMTiles protocol with a dynamic `import()`
    when the map enters the viewport or on idle.
  - Keep the list view available while the map loads and as a fallback without WebGL.
  - Load h3-js only for "Use my area".
  - Target: initial JS under 100 KB gzip; map chunks on demand.
- **Offline PWA**
  - Service worker (for example vite-plugin-pwa):
    - precache the app shell;
    - cache the latest snapshot with stale-while-revalidate;
    - cache PMTiles ranges carefully, with a size cap for fonts and sprites.
  - Show the last snapshot when offline, labelled with its time.
  - The browser's service-worker cache is needed for offline use, but TDDDG §25 is a question for the lawyer. Gate it behind
    a setting if needed.
- **i18n DE/EN**
  - Message catalogs for `de` and `en`, including mood, place and reason labels and alt text.
  - Use the language from the URL path (`/de/…`, `/en/…`) or the browser's `Accept-Language`. Don't store a preference unless
    the user picks one.
  - Map labels: the Protomaps style supports `lang: "de"`. Add the German glyph ranges needed for map labels.
- **Trim unused font subsets.** Only keep Latin and Latin-ext for the UI fonts, to cut weight.
- **Accessibility**
  - Keep the list view, the legend with text and patterns, keyboard tabs and radios, and reduced motion.
  - Audit with axe in CI plus a manual screen-reader pass.

## Share cards (server-rendered)

- **Renderer:** a Worker route `/card/:city/:window/:format.png` built from the same R2 snapshot.
  - Draw with `satori` + `resvg` (SVG to PNG) or OffscreenCanvas.
  - Store the result in R2 keyed by snapshot version, so each snapshot is rendered once.
- **Sizes** (decision 4): 1600×900 for X, 1200×630 for link previews, 1080×1080 for Instagram, 1080×1350 for LinkedIn and Instagram portrait.
- **Alt text:** generated from the snapshot, in DE and EN.
- **Privacy:** cards use only city-level aggregates, and only for cities above the threshold.
- **Sharing is manual.** Alek posts; drafts only for X and LinkedIn.
- **OG tags:** city pages point to the card URL, so shared links show the card.

## Embeds

- `/embed/:city`: a small mood card (mostly X, index, today vs usual, "Add your mood" link) with no cookies and no third-party requests.
- Headers:
  - `/embed/*` gets `frame-ancestors *` (or an allow-list);
  - the main site keeps `frame-ancestors 'none'`.
- Free with a small credit line. White-label (paid) is post-MVP.
- Embed loads can be counted as a server-side counter per city, with no visitor ID.

## Analytics without cookies

- **No analytics script and no third-party analytics.**
- **Count usage server-side with aggregate counters:**
  - submissions (already counters);
  - card renders;
  - embed loads;
  - snapshot fetches (sampled, by city only).
- **Cloudflare Web Analytics:** a beacon script from Cloudflare. Only turn it on if the lawyer agrees it's acceptable
  without consent; otherwise leave it off at launch.
- **Success metrics (from the concept):**
  - cities unlocked;
  - share of visitors who submit;
  - return rate;
  - share-card shares;
  - rejected or quarantined submissions.
  Set baselines after the first two weeks.

## Testing and CI

- **Unit tests (vitest):**
  - aggregation, k-roll-up, shrinkage and happy places (existing);
  - request validation;
  - limiter rules with a fake clock;
  - salt rotation;
  - quarantine;
  - snapshot shape.
- **Integration tests:** `wrangler dev` / `@cloudflare/vitest-pool-workers` with local D1, DO and R2. Cover the submit → cron →
  snapshot → map path.
- **E2E (Playwright, desktop and mobile):**
  - the picker flow;
  - the map;
  - happy places;
  - the time filter;
  - share cards;
  - world view (existing);
  - DE/EN;
  - the embed.
  - Privacy assertions: no cookies or storage; no third-party requests (except Turnstile on submit, if kept).
- **CI (GitHub Actions on `main`):**
  - typecheck, unit, integration, build, Playwright, and axe;
  - Lighthouse CI budgets: JS size and LCP;
  - deploy to staging on `main`, production by manual trigger.

## Munich launch and Starnberg beta

- **Starnberg beta (home town, small):**
  - city-level display by default;
  - hexes only once they pass k;
  - Alek's own network as the first contributors;
  - use it to test the whole pipeline and the cooldown UX.
- **Munich soft launch:**
  - **Empty-map strategy (concept):** no fake data in production.
    - Before the city unlocks, show progress: "x more shares until Munich's map opens".
    - Unlock hexes by roll-up level as counts allow.
  - **Growth, no paid ads:** local communities, student groups, subreddits, newsletters.
    - X and LinkedIn posts are drafts only; Alek presses Post.
  - **Seasonal hooks:** Christmas markets, Monday vs Friday.
  - Always label the data as "mood of people who shared".
- **Launch checklist:**
  - lawyer review done;
  - Impressum and privacy policy live;
  - monitoring of error rates and quarantine;
  - a rollback plan (previous Worker version).

## Launch blockers (not legal advice)

1. **Lawyer review** of:
   - the salted-hash 24 h limiter (lawful basis, legitimate interest);
   - Turnstile under TDDDG §25 (device storage and access);
   - Cloudflare as a US provider: transfers and safeguards (the EU jurisdiction limits storage location only);
   - service-worker caching and any preference storage;
   - minimum age 16;
   - mood data as health-adjacent (GDPR Art. 9 risk).
   Start this in week 1 so the answer arrives before week 3.
2. **Impressum** (DDG §5), DE and EN.
3. **Privacy policy** (DE/EN) that states exactly what the limiter holds and for how long, and Turnstile's role.
4. **Short DPIA draft** and **terms**.

## Open decisions for Alek

1. **Smoothing weight (prior m):** the concept starts at 10, the prototype uses 50. Options: keep 50, tune on real data, or
   rank by a lower confidence bound.
2. **World-view scope:** in MVP or v2 (the concept puts it in v2); German cities only, or Europe and beyond.
3. **World-city threshold:** how many shares before a city gets a dot on the world map (the prototype assumed 250). Is this
   the same as "city unlocked" for Munich?
4. **Share-card sizes:** 1600×900 for X (concept) vs 1200×630 for link previews, 1080×1350 portrait (concept), plus an
   optional 1080×1080 square.
5. **Domain and name:** Stimmung, Moodweather, Cityfeel or Mood Mapping. Check availability and trademarks.
6. Also open from the concept:
   - k = 10 for small cities, or a lower k with city-level-only display;
   - whether to run a free insights pilot for a case study;
   - Cloudflare EU jurisdiction vs an EU-only provider.
