/**
 * Post-build step for the DEMO deployment (runs after `vite build`, see `pnpm build`).
 * Everything the live Worker would render on request is rendered once, here, and shipped as static assets:
 *
 *   dist/card/{city}-{lang}-{x|square|portrait}.png   share cards (SVG → PNG with resvg, fonts from worker/fonts)
 *   dist/share/{city}-{lang}/index.html               link-preview pages: Open Graph tags + redirect to the app
 *   dist/embed/{city}/index.html, .../de/index.html   iframe widgets (no JS, no cookies, no third-party requests)
 *   dist/index.html                                   gets default Open Graph tags (Munich, English)
 *   dist/_headers                                     + a strict CSP for the embeds, framable from any site
 *
 * Data: the seeded demo data (worker/seeded-cards.json, made by `pnpm cards:seed`). No runtime rendering, no Worker CPU.
 *
 * SITE_URL (env or --site-url=…) is the public origin, needed for absolute og:image / link URLs.
 *   SITE_URL=https://mood.example.com pnpm build
 */
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { CITIES } from "../src/config";
import { LANGS, cityName, tr } from "../src/i18n";
import { cardData, cardSvg, CARD_SIZES, type CardFormat } from "../worker/card";
import { embedCsp, embedHtml } from "../worker/embed";
import { ogTags } from "../worker/og";
import { embedHeaders } from "./headers";
import { parseFrameAncestors } from "../shared/frame-ancestors";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const arg = (name: string) => process.argv.find((a: string) => a.startsWith(`--${name}=`))?.split("=")[1];

const requireUrl = process.argv.includes("--require-site-url");
let site = (arg("site-url") ?? process.env.SITE_URL ?? "").trim().replace(/\/+$/, "");
if (!site) {
  if (requireUrl) {
    console.error("SITE_URL is not set. Set it to the public origin of your deployment, e.g. SITE_URL=https://mood.example.com");
    process.exit(1);
  }
  site = "http://localhost:4173";
  console.warn(`[build-static] SITE_URL not set: using ${site} for Open Graph and embed links (fine for local tests, not for a deploy).`);
}
if (!/^https?:\/\/[^/\s]+$/.test(site)) { console.error(`SITE_URL must be an origin like https://example.com (got "${site}")`); process.exit(1); }

const write = (rel: string, data: string | Uint8Array) => {
  const p = join(dist, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
};
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

await initWasm(readFileSync(join(root, "node_modules/@resvg/resvg-wasm/index_bg.wasm")));
const fonts = ["Fraunces-SemiBold.ttf", "IBMPlexSans-Regular.ttf", "IBMPlexSans-SemiBold.ttf"].map((f) => readFileSync(join(root, "worker/fonts", f)));
const png = (svg: string) =>
  new Resvg(svg, { font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: "IBM Plex Sans" } }).render().asPng();

let cards = 0;
for (const city of CITIES) {
  for (const lang of LANGS) {
    const d = cardData(city.id, lang, null, true); // seeded demo data, labelled "Demo data"
    for (const fmt of Object.keys(CARD_SIZES) as CardFormat[]) {
      write(`card/${city.id}-${lang}-${fmt}.png`, png(cardSvg(d, fmt)));
      cards++;
    }
    // link-preview page: crawlers read the tags, people are sent on to the app
    const target = `/?city=${city.id}&lang=${lang}`;
    const page = `${site}/share/${city.id}-${lang}/`;
    const name = cityName(city.id, lang);
    const tags = ogTags(site, city.id, lang, { image: `${site}/card/${city.id}-${lang}-x.png`, page });
    write(`share/${city.id}-${lang}/index.html`, `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(tr(lang, "embed.title", { city: name }))} · Mood Mapping</title>
  <meta name="description" content="${esc(tr(lang, "meta.description"))}">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <meta http-equiv="refresh" content="0;url=${esc(target)}">
  ${tags}
</head><body style="font:16px system-ui;margin:2rem"><p><a href="${esc(target)}">${esc(tr(lang, "embed.open"))}</a></p></body></html>
`);
    // iframe widget (English at /embed/{city}/, German at /embed/{city}/de/)
    write(`embed/${city.id}/${lang === "de" ? "de/" : ""}index.html`, embedHtml(d, site, null));
  }
}

// default Open Graph tags on the app itself (Munich, English; per-city/language previews use /share/…)
const indexPath = join(dist, "index.html");
const index = readFileSync(indexPath, "utf8");
if (!index.includes("og:image")) {
  const tags = ogTags(site, "munich", "en", { image: `${site}/card/munich-en-x.png`, page: `${site}/` });
  writeFileSync(indexPath, index.replace("</head>", `  ${tags}\n</head>`));
}

// licences travel with the site (OFL fonts, ODbL map data, libraries)
copyFileSync(join(root, "NOTICE.md"), join(dist, "licenses.txt"));

const ancestors = parseFrameAncestors(process.env.EMBED_FRAME_ANCESTORS);
appendFileSync(join(dist, "_headers"), embedHeaders(await embedCsp(ancestors)));
console.log(`[build-static] embed frame-ancestors: ${ancestors.join(" ")}`);
console.log(`[build-static] ${cards} cards, ${CITIES.length * LANGS.length} share pages, ${CITIES.length * LANGS.length} embeds for ${site}`);
