# Share cards and Open Graph

`GET /card/{city}.png?format=x|square|portrait&lang=en|de` returns a PNG rendered in the Worker
(SVG → PNG with `@resvg/resvg-wasm`, self-hosted OFL fonts in `worker/fonts/`, no third-party requests).

What a card can show:

| City state | Preview (`CARD_SEEDED_FALLBACK=true`) | Staging / production |
| --- | --- | --- |
| Unlocked, published snapshot | live: city summary, index, published cells (all ≥ k, already rolled up) | same |
| Collecting / no snapshot | seeded demo data, labelled "Preview data" / "prototype data" | numbers-free "collecting" card |

- Only the published snapshot (`snapshots/{city}/latest.json`) is read: never D1, never per-person data.
- The hexes are the snapshot's "all" window cells, so the k-threshold, roll-up and daily stickiness from
  [DISCLOSURE.md](DISCLOSURE.md) carry over unchanged. Server cards draw colour dots instead of emoji.
- PNGs are cached in R2 at `cards/{city}/{version}/{format}-{lang}.png`; the snapshot job deletes cards of
  older versions. Responses carry an `ETag` per version, so repeat unfurls get `304`.
- `/` and `/index.html` get `og:*` and `twitter:*` tags via `HTMLRewriter` for `?city=` and `?lang=`
  (falling back to Munich and the `Accept-Language` header). Page views do not read R2 or D1.
- The share dialog shows the link (`/?city=…&lang=…`) next to the client-rendered download. Posting stays manual.

CPU: a cold render takes roughly 100–300 ms of CPU (wasm init + fonts). That needs the Workers Paid plan
(the free plan's 10 ms limit would show error 1102); cached cards cost one R2 read.
