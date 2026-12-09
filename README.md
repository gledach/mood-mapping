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
pnpm test                     # vitest: aggregation, k-anonymity, roll-up, shrinkage, happy places
pnpm build && pnpm test:e2e   # Playwright smoke at 1440×900 and 390×844 against vite preview
BASE_URL=https://mood-mapping-preview.fizikaneri.workers.dev SHOTS_DIR=../mood-mapping-shots pnpm test:e2e
```

Deploy: `scripts/upload-tiles.sh` (once per basemap build), then `pnpm deploy` (needs `CLOUDFLARE_API_TOKEN` in the environment).

## Deliberate differences from the concept (prototype only)

- **Fake data.** The concept says "seed no fake data" for launch; this is a design prototype only.
- **World view** is in here although the concept puts it after the MVP.
- **Shrinkage prior m = 50** instead of 10: with realistic noise, m = 10 let 13-share hexes beat 400-share parks. Proposal: tune with real data or rank by a lower confidence bound.
- **Submissions appear instantly** (local to the tab) so the flow is demoable; the real app publishes snapshots every 5–15 min.
- **Share-card sizes**: 1200×630, 1080×1080 and 1080×1350 (concept lists 1080×1350 and 1600×900).
- **Map colour** uses the smoothed score, so thin hexes don't flash extreme colours.
- No Turnstile, rate limiter, Worker API, D1 or snapshot cron yet (MVP weeks 1–2). No service worker yet (manifest only).

Not legal advice: the 24 h limiter, Turnstile and Cloudflare transfers need a lawyer's review before public launch.

Map data © OpenStreetMap contributors, basemap © Protomaps.
