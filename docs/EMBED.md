# Embeddable widget for local media

A small, static widget that shows how a city feels, for news sites and local blogs.

```html
<iframe src="https://mood-mapping-preview.fizikaneri.workers.dev/embed/munich?lang=de"
        title="So fühlt sich München – Mood Mapping"
        width="100%" height="330" style="border:0;max-width:640px"
        loading="lazy" referrerpolicy="no-referrer"></iframe>
```

- Cities: `munich`, `starnberg`. Languages: `lang=en` (default) or `lang=de`.
- Height: about 330 px on desktop, about 520 px on narrow phones (the map moves below the text).
- Light and dark follow the reader's system setting.
- Please keep a meaningful `title` on the iframe (screen readers announce it).
- The production domain will replace the preview URL before launch.

## What the reader's browser loads

Exactly one request: the HTML page from our Worker. No JavaScript, no cookies, no storage, no web fonts,
no images, no analytics, no third-party requests. The map and the bar are inline SVG. The only link is the
credit "Open the mood map", which opens the full site in a new tab (`rel="noopener"`, no referrer).

Response headers enforce this:

- `Content-Security-Policy: default-src 'none'; style-src 'sha256-…'; img-src 'none'; frame-ancestors *; base-uri 'none'; form-action 'none'`
  (the hash covers only the widget's own stylesheet; the main app keeps `frame-ancestors 'none'`)
- `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Robots-Tag: noindex`, no `Set-Cookie`
- `Cache-Control: public, max-age=300` with an `ETag` per snapshot version

Because the page sets no cookies and loads nothing from third parties, embedding it needs no consent banner
on the publisher's side under TDDDG §25 as far as we can tell (not legal advice; the lawyer review before
launch should confirm this together with the Cloudflare transfer question, since the reader's IP reaches
Cloudflare when the iframe loads).

## What it shows

The same data as the share cards ([CARDS.md](CARDS.md)): only the published snapshot of an unlocked city
(28-day pattern, all ≥ k, rolled up). While a city is still collecting, it shows how many shares are missing
and no numbers. On the preview, collecting cities show clearly labelled seeded data instead.
