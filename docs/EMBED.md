# Embeddable widget for local media

A small, static widget that shows how a city feels, for news sites and local blogs.

Demo deployment (static pages, default): English at `/embed/{city}/`, German at `/embed/{city}/de/`.
Live deployment (`env.live`): `/embed/{city}?lang=en|de`, rendered by the Worker from the published snapshot.

```html
<iframe src="https://moodmap.apsolut.dev/embed/munich/de/"
        title="So fühlt sich München – Mood Mapping"
        width="100%" height="330" style="border:0;max-width:640px"
        loading="lazy" referrerpolicy="no-referrer"></iframe>
```

- Cities: `munich`, `starnberg`. Languages: English (default) or German.
- Height: about 330 px on desktop, about 520 px on narrow phones (the map moves below the text).
- Light and dark follow the reader's system setting.
- Please keep a meaningful `title` on the iframe (screen readers announce it).

## What the reader's browser loads

Exactly one request: the HTML page from our Worker. No JavaScript, no cookies, no storage, no web fonts,
no images, no analytics, no third-party requests. The map and the bar are inline SVG. The only link is the
credit "Open the mood map", which opens the full site in a new tab (`rel="noopener"`, no referrer).

Response headers enforce this:

- `Content-Security-Policy: default-src 'none'; style-src 'sha256-…'; img-src 'none'; frame-ancestors 'self' https://moodmap.apsolut.dev https://*.apsolut.dev https://gledach.de https://www.gledach.de https://aleksandarperisic.com https://www.aleksandarperisic.com; base-uri 'none'; form-action 'none'`
  (the hash covers only the widget's own stylesheet; the main app keeps `frame-ancestors 'none'`)

## Who may embed it

The widget can only be framed by its own origin and by an allowlist (`shared/frame-ancestors.ts`):

`'self'`, `https://moodmap.apsolut.dev`, `https://*.apsolut.dev`, `https://gledach.de`, `https://www.gledach.de`,
`https://aleksandarperisic.com`, `https://www.aleksandarperisic.com`.

Other sites get a blank frame: the browser refuses to display a page whose `frame-ancestors` does not include them.
Forks change the list with the build-time environment variable **`EMBED_FRAME_ANCESTORS`** (space- or comma-separated origins,
`https://*.example.com` allowed for subdomains; `'self'` is always added; `*` is not accepted):

```bash
EMBED_FRAME_ANCESTORS="https://news.example https://*.news.example" SITE_URL=https://mood.example.com pnpm run deploy
```

In live mode (`env.live`) the same variable is a Worker var in `wrangler.jsonc`.

## Basemap tiles and hotlinking

The map tiles (`/tiles/*.pmtiles`) are served by the small demo Worker, which refuses cross-site hotlinking
(`worker/tiles.ts`, `tileRequestAllowed`):

- `Sec-Fetch-Site: same-origin` or `none` (the app itself, direct navigation): allowed.
- Otherwise, if `Origin` or `Referer` is present: allowed only for our own origin or the allowlist above; others get **403**.
- No browser metadata and no `Origin`/`Referer` (curl, scripts): allowed by default, because such clients can fake any header
  anyway. Set `TILE_ALLOW_NO_ORIGIN` = `"false"` to refuse them too.

This is a courtesy guard against other sites using our tiles and R2 reads, not an access control. The cost is a few header
reads and string comparisons per tile request (see [DEMO-MODE.md](DEMO-MODE.md) for CPU).
- `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Robots-Tag: noindex`, no `Set-Cookie`
- `Cache-Control: public, max-age=300` with an `ETag` per snapshot version

Because the page sets no cookies and loads nothing from third parties, embedding it needs no consent banner
on the publisher's side under TDDDG §25 as far as we can tell (not legal advice; the lawyer review before
launch should confirm this together with the Cloudflare transfer question, since the reader's IP reaches
Cloudflare when the iframe loads).

## What it shows

In the demo, the pages are generated at build time from seeded data and carry a "Demo data" badge. In live mode:

The same data as the share cards ([CARDS.md](CARDS.md)): only the published snapshot of an unlocked city
(28-day pattern, all ≥ k, rolled up). While a city is still collecting, it shows how many shares are missing
and no numbers. With `CARD_SEEDED_FALLBACK=true`, collecting cities show clearly labelled seeded data instead.
