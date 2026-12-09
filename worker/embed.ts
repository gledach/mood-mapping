import { CITIES, MOODS } from "../src/config";
import { happinessIndex } from "../src/aggregate";
import { cityName, fmtN, isLang, locale, moodName, tr, type Lang } from "../src/i18n";
import { parseFrameAncestors } from "../shared/frame-ancestors";
import { cardData, hexPolygons, type CardData } from "./card";
import type { Env } from "./env";
import { latestSnapshot } from "./snapshot-serve";

/**
 * Embeddable widget for local media: GET /embed/{city}?lang=en|de
 * Static HTML rendered in the Worker from the published snapshot (same data and rules as share cards).
 * No JavaScript, no cookies, no storage, no third-party requests (system fonts, inline SVG); the only
 * outgoing thing is the credit link, which opens the full map in a new tab.
 */

const CSS = `
:root{color-scheme:light dark;--bg:#f6f2ea;--fg:#1f1d1a;--muted:#5c564d;--line:#ddd6c8;--chip:#1f3a34;--chipfg:#f6f2ea;--link:#1f5f53}
@media (prefers-color-scheme:dark){:root{--bg:#1b1a18;--fg:#f3efe7;--muted:#c2bbb0;--line:#3a3732;--chip:#d9efe9;--chipfg:#13201d;--link:#9fd9cb}}
*{box-sizing:border-box}html,body{margin:0;height:100%}
body{background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:16px 18px}
main{display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start}
.text{flex:1 1 220px;min-width:0}
.eyebrow{margin:0 0 4px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
h1{margin:0 0 6px;font:600 24px/1.15 Georgia,"Times New Roman",serif}
.mood{margin:0 0 10px;font-size:17px}
.mood span[aria-hidden]{font-size:22px;vertical-align:-2px;margin-right:4px}
.index{margin:0 0 12px;color:var(--muted)}.index strong{font:600 26px Georgia,serif;color:var(--fg);margin-right:4px}
.bar{display:block;width:100%;height:12px;border-radius:6px;overflow:hidden}
ul{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-wrap:wrap;gap:4px 14px;font-size:13px}
li svg{vertical-align:-1px;margin-right:4px}
.map{flex:0 1 200px;min-width:140px}.map svg{width:100%;height:auto;display:block}
footer{margin-top:12px;padding-top:8px;border-top:1px solid var(--line);font-size:12px;color:var(--muted);display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center}
a{color:var(--link);font-weight:600}a:focus-visible{outline:2px solid var(--link);outline-offset:2px}
.badge{background:var(--chip);color:var(--chipfg);border-radius:999px;padding:1px 8px;font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.04em}
`.trim();

let cssHash: Promise<string> | null = null;
function styleHash(): Promise<string> {
  cssHash ??= crypto.subtle.digest("SHA-256", new TextEncoder().encode(CSS)).then((b) => "sha256-" + btoa(String.fromCharCode(...new Uint8Array(b))));
  return cssHash;
}

/**
 * The embed's Content-Security-Policy: its own stylesheet (by hash), nothing else, and framable only by the
 * allowlist (shared/frame-ancestors.ts; EMBED_FRAME_ANCESTORS) plus its own origin.
 */
export async function embedCsp(frameAncestors: readonly string[]): Promise<string> {
  return `default-src 'none'; style-src '${await styleHash()}'; img-src 'none'; frame-ancestors ${frameAncestors.join(" ")}; base-uri 'none'; form-action 'none'`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function embedHtml(d: CardData, origin: string, generatedAt: string | null): string {
  const l = d.lang, city = cityName(d.cityId, l);
  const link = `${origin}/?city=${d.cityId}&lang=${l}`;
  const title = tr(l, "embed.title", { city });
  const eyebrow = `${tr(l, "days.every")}, ${tr(l, "hours.all")}`;
  let body: string;
  if (!d.summary) {
    body = `<div class="text"><p class="eyebrow">Mood Mapping</p><h1>${esc(title)}</h1><p>${esc(tr(l, "embed.collecting", { n: fmtN(d.needed, l) }))}</p></div>`;
  } else {
    const s = d.summary, dom = MOODS[s.dominant];
    const order = s.shares.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v);
    let x = 0;
    const rects = order.map((o) => { const r = `<rect x="${(x * 100).toFixed(2)}" width="${(o.v * 100).toFixed(2)}" height="12" fill="${MOODS[o.i].color}"/>`; x += o.v; return r; }).join("");
    const top = order.slice(0, 4).map((o) => `<li><svg width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="5" fill="${MOODS[o.i].color}"/></svg>${esc(moodName(o.i, l))} ${Math.round(o.v * 100)} %</li>`).join("");
    const shares = order.map((o) => `${moodName(o.i, l)} ${Math.round(o.v * 100)} %`).join(", ");
    const map = d.hexes.length
      ? `<div class="map"><svg viewBox="0 0 200 170" role="img" aria-label="${esc(tr(l, "embed.mapAlt", { city }))}">${hexPolygons(d.hexes, { x: 2, y: 2, w: 196, h: 166 }, s.mean, "none").join("")}</svg></div>`
      : "";
    body = `<div class="text"><p class="eyebrow">Mood Mapping · ${esc(eyebrow)}</p><h1>${esc(title)}</h1>
<p class="mood"><span aria-hidden="true">${dom.emoji}</span>${esc(tr(l, "mostly", { mood: moodName(s.dominant, l) }))}</p>
<p class="index"><strong>${happinessIndex(s.mean)}</strong>${esc(tr(l, "legend.index"))}</p>
<svg class="bar" viewBox="0 0 100 12" preserveAspectRatio="none" role="img" aria-label="${esc(shares)}">${rects}</svg>
<ul>${top}</ul></div>${map}`;
  }
  const foot: string[] = [];
  if (d.summary) foot.push(esc(tr(l, "embed.based", { n: fmtN(d.summary.n, l) })));
  if (generatedAt && d.kind === "live")
    foot.push(esc(tr(l, "embed.updated", { t: new Date(generatedAt).toLocaleString(locale(l), { dateStyle: "medium", timeStyle: "short", timeZone: CITIES.find((c) => c.id === d.cityId)?.tz ?? "Europe/Berlin" }) })));
  if (d.kind === "seeded") foot.push(`<span class="badge">${esc(tr(l, "embed.preview"))}</span>`);
  foot.push(`<a href="${esc(link)}" target="_blank" rel="noopener">${esc(tr(l, "embed.open"))}</a>`);
  return `<!doctype html>
<html lang="${l}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)} · Mood Mapping</title><style>${CSS}</style></head>
<body><main>${body}</main><footer>${foot.join(" · ")}</footer></body></html>`;
}

export async function serveEmbed(req: Request, env: Env, url: URL): Promise<Response> {
  const m = /^\/embed\/([a-z-]+)\/?$/.exec(url.pathname);
  if (!m || !CITIES.some((c) => c.id === m[1])) return new Response("Not found", { status: 404 });
  if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  const lang = url.searchParams.get("lang") ?? "en";
  if (!isLang(lang)) return new Response("Bad request", { status: 400 });
  const snap = await latestSnapshot(env, m[1]);
  const d = cardData(m[1], lang as Lang, snap, env.CARD_SEEDED_FALLBACK === "true");
  const etag = `"embed-${d.version}-${lang}"`;
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "public, max-age=300",
    etag,
    "content-security-policy": await embedCsp(parseFrameAncestors(env.EMBED_FRAME_ANCESTORS)),
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "permissions-policy": "geolocation=(), camera=(), microphone=(), interest-cohort=()",
    "x-robots-tag": "noindex",
  });
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(req.method === "HEAD" ? null : embedHtml(d, url.origin, snap?.generated_at ?? null), { headers });
}

export { CSS as EMBED_CSS };
