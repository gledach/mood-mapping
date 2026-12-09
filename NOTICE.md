# Third-party notices and attribution

Mood Mapping itself is MIT-licensed (see [LICENSE](LICENSE)). It builds on the following. Nothing here is endorsed by
the projects named.

## Map data: OpenStreetMap (ODbL) via Protomaps

- The basemap tiles (`public/tiles/*.pmtiles`, not committed; you create them with `pnpm tiles:fetch`) are extracts of the
  [Protomaps basemap](https://docs.protomaps.com/basemaps/downloads), a *Produced Work* derived from
  **OpenStreetMap** data.
- **© OpenStreetMap contributors**, available under the [Open Database Licence (ODbL) 1.0](https://www.openstreetmap.org/copyright).
  Attribution is required and is shown in the map's attribution control and in the app under Privacy → "Credits and licences".
  If you reuse the tiles, keep the attribution (`© OpenStreetMap contributors`, plus Protomaps if you like) visible.
- The Protomaps basemap generator and `@protomaps/basemaps` are BSD-3-Clause; the daily builds are published by Protomaps.
  Builds are only kept for about a week upstream, so copy the extract to your own storage (this repo does: your own R2 bucket).
- Tiles are served from your own domain; no tile request goes to a third-party server.

## Fonts

| Font | Where | Licence |
| --- | --- | --- |
| Fraunces | UI (via `@fontsource/fraunces`), share cards (`worker/fonts`) | SIL OFL 1.1: `worker/fonts/OFL-Fraunces.txt` |
| IBM Plex Sans, IBM Plex Mono | UI (via `@fontsource`), share cards | SIL OFL 1.1: `worker/fonts/OFL-IBMPlexSans.txt` |
| Noto Sans (map label glyphs as PBF) | `public/basemap/fonts/` from [protomaps/basemaps-assets](https://github.com/protomaps/basemaps-assets) | SIL OFL 1.1: `public/basemap/fonts/OFL.txt` |

The fonts are used unmodified apart from format conversion and subsetting (woff2 / ttf / pbf), which the OFL allows.
They are not sold on their own. The Reserved Font Names are not used for derived fonts.

## Map sprites

`public/basemap/sprites/` (from protomaps/basemaps-assets) are derived from [tangrams/icons](https://github.com/tangrams/icons),
MIT, © 2017 Mapzen: see `public/basemap/sprites/LICENSE-tangrams-icons.md`.

## Libraries (runtime / build)

| Package | Licence |
| --- | --- |
| maplibre-gl | BSD-3-Clause |
| pmtiles | BSD-3-Clause |
| @protomaps/basemaps | BSD-3-Clause |
| h3-js (Uber H3) | Apache-2.0 |
| @resvg/resvg-wasm (share cards, build time and the live Worker) | MPL-2.0 |
| @fontsource/* (font packaging) | MIT (fonts: OFL-1.1) |

Dev tools (Vite, Vitest, Playwright, axe-core, Wrangler, TypeScript, tsx) keep their own licences; see `pnpm-lock.yaml`.

## Trademarks and services

"Cloudflare", "Workers", "R2", "D1" and "Turnstile" are trademarks of Cloudflare, Inc. This project is not affiliated with
Cloudflare, OpenStreetMap, Protomaps or any font foundry.

## The demo data is fake

The demo shows **seeded, synthetic data** generated in the browser (`src/data.ts`). It does not describe how real people feel.
