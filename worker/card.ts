import { cellToBoundary, cellToChildren } from "h3-js";
import { CITIES, MOODS } from "../src/config";
import { happinessColor, happinessIndex, shrinkScore } from "../src/aggregate";
import { cityName, fmtN, isLang, moodName, tr, type Lang } from "../src/i18n";
import type { Snapshot, SnapSummary } from "../src/snapshot-types";
import type { Env } from "./env";
import { latestSnapshot } from "./snapshot-serve";
import seeded from "./seeded-cards.json";

/**
 * Server-rendered share cards: GET /card/{city}.png?format=x|square|portrait&lang=en|de
 * Only aggregates from the published snapshot (no D1), only for unlocked cities. Below the threshold the card
 * says "collecting"; on the preview (CARD_SEEDED_FALLBACK=true) it shows clearly labelled seeded data instead.
 * Rendered as SVG → PNG with resvg (WASM) and self-hosted fonts, cached in R2 per snapshot version.
 */
export type CardFormat = "x" | "square" | "portrait";
export const CARD_SIZES: Record<CardFormat, [number, number]> = { x: [1200, 630], square: [1080, 1080], portrait: [1080, 1350] };

export interface CardHex { id: string; res: 8 | 7 | 6; n: number; mean: number }
export interface CardData {
  cityId: string;
  lang: Lang;
  kind: "live" | "seeded" | "collecting";
  summary: SnapSummary | null;
  usual: number | null;
  hexes: CardHex[];
  needed: number;
  version: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Approximate wrapping (no font metrics in the Worker): ~0.52 em per character for Fraunces SemiBold. */
export function wrapText(text: string, maxPx: number, sizePx: number, em = 0.52): string[] {
  const max = Math.max(4, Math.floor(maxPx / (sizePx * em)));
  const out: string[] = [];
  let line = "";
  for (const w of text.split(" ")) {
    const next = line ? line + " " + w : w;
    if (next.length > max && line) { out.push(line); line = w; } else line = next;
  }
  if (line) out.push(line);
  return out;
}

/** Res-8 hexes to draw: shown hexes plus the children of merged areas that aren't shown on their own. */
export function hexesFromSnapshot(s: Snapshot): CardHex[] {
  const w = s.windows.all;
  if (!w) return [];
  const out: CardHex[] = w.cells.map((c) => ({ id: c.id, res: 8, n: c.n, mean: c.mean }));
  const seen = new Set(out.map((h) => h.id));
  for (const a of [...w.areas].sort((x, y) => y.res - x.res))
    for (const ch of cellToChildren(a.id, 8)) if (!seen.has(ch)) { seen.add(ch); out.push({ id: ch, res: a.res, n: a.n, mean: a.mean }); }
  return out;
}

export function cardData(cityId: string, lang: Lang, snap: Snapshot | null, seededFallback: boolean): CardData {
  if (snap && snap.status === "unlocked" && snap.windows.all?.summary) {
    return { cityId, lang, kind: "live", summary: snap.windows.all.summary, usual: snap.today_vs_usual?.usual ?? null, hexes: hexesFromSnapshot(snap), needed: 0, version: snap.version };
  }
  const needed = snap ? snap.needed : 250;
  if (seededFallback) {
    const c = (seeded.cities as unknown as Record<string, { summary: SnapSummary; cells: [string, number, number, number][] }>)[cityId];
    return {
      cityId, lang, kind: "seeded", summary: c.summary, usual: null,
      hexes: c.cells.map(([id, res, n, mean]) => ({ id, res: res as 8 | 7 | 6, n, mean })), needed, version: "seeded-" + seeded.version,
    };
  }
  return { cityId, lang, kind: "collecting", summary: null, usual: null, hexes: [], needed, version: `collecting-${needed}-${snap?.version ?? "none"}` };
}

export function cardAlt(d: CardData): string {
  const l = d.lang, city = cityName(d.cityId, l);
  if (!d.summary) return `${tr(l, "card.collecting", { city })}. ${tr(l, "card.collectingSub", { n: fmtN(d.needed, l) })}`;
  const top = d.summary.shares.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s).slice(0, 3).map((x) => `${moodName(x.i, l)} ${Math.round(x.s * 100)} %`).join(", ");
  const alt = tr(l, "card.alt", {
    city, mood: moodName(d.summary.dominant, l).toLowerCase(), window: `${tr(l, "days.every")}, ${tr(l, "hours.all")}`,
    i: happinessIndex(d.summary.mean), u: d.usual ?? "–", top, n: fmtN(d.summary.n, l),
  });
  return d.kind === "seeded" ? `${alt} (${tr(l, "card.sourceProto")})` : alt;
}

/** SVG polygons for published hexes, fitted into a box (equirectangular, latitude-corrected). */
export function hexPolygons(hexes: CardHex[], box: { x: number; y: number; w: number; h: number }, cityMean: number, stroke: string): string[] {
  if (!hexes.length) return [];
  const pts = hexes.flatMap((h) => cellToBoundary(h.id));
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  for (const [lat, lng] of pts) { minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat); minLng = Math.min(minLng, lng); maxLng = Math.max(maxLng, lng); }
  const kx = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
  const sc = Math.min(box.w / ((maxLng - minLng) * kx || 1), box.h / (maxLat - minLat || 1));
  const ox = box.x + (box.w - (maxLng - minLng) * kx * sc) / 2, oy = box.y + (box.h - (maxLat - minLat) * sc) / 2;
  return hexes.map((h) => {
    const poly = cellToBoundary(h.id).map(([lat, lng]) => `${(ox + (lng - minLng) * kx * sc).toFixed(1)},${(oy + (maxLat - lat) * sc).toFixed(1)}`).join(" ");
    return `<polygon points="${poly}" fill="${happinessColor(shrinkScore(h.n, h.mean, cityMean))}" fill-opacity="${h.res === 8 ? 1 : 0.6}" stroke="${stroke}" stroke-width="1"/>`;
  });
}

export function cardSvg(d: CardData, fmt: CardFormat): string {
  const [W, H] = CARD_SIZES[fmt];
  const l = d.lang, city = cityName(d.cityId, l);
  const wide = fmt === "x";
  const pad = wide ? 64 : 72;
  const serif = "Fraunces SemiBold, Fraunces", sans = "IBM Plex Sans";
  const parts: string[] = [`<rect width="${W}" height="${H}" fill="#f6f2ea"/>`];
  const mapBox = wide ? { x: W * 0.56, y: 60, w: W * 0.4, h: H - 120 } : { x: pad, y: H * 0.43, w: W - pad * 2, h: H * 0.36 };
  const textW = wide ? W * 0.5 - pad : W - pad * 2;
  const text = (x: number, y: number, size: number, fam: string, fill: string, s: string, weight = 400) =>
    `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="${fam}" font-weight="${weight}" font-size="${size}" fill="${fill}">${esc(s)}</text>`;

  // hex mini-map (only what the snapshot publishes)
  parts.push(...hexPolygons(d.hexes, mapBox, d.summary?.mean ?? 0.3, "#f6f2ea"));

  const eyebrow = `MOOD MAPPING  ·  ${tr(l, "days.every")}, ${tr(l, "hours.all")}`.toUpperCase();
  parts.push(text(pad, pad + 8, wide ? 22 : 26, sans, "#615b52", eyebrow, 600));
  const hSize = wide ? 56 : 74;
  let y = pad + 30 + hSize;
  if (!d.summary) {
    for (const line of wrapText(tr(l, "card.collecting", { city }), textW, hSize)) { parts.push(text(pad, y, hSize, serif, "#1f1d1a", line, 600)); y += hSize * 1.12; }
    y += 20;
    for (const line of wrapText(tr(l, "card.collectingSub", { n: fmtN(d.needed, l) }), textW, wide ? 26 : 32, 0.5)) { parts.push(text(pad, y, wide ? 26 : 32, sans, "#615b52", line)); y += (wide ? 26 : 32) * 1.35; }
  } else {
    const s = d.summary;
    for (const line of wrapText(tr(l, "card.head", { city, mood: moodName(s.dominant, l).toLowerCase() }), textW, hSize)) { parts.push(text(pad, y, hSize, serif, "#1f1d1a", line, 600)); y += hSize * 1.12; }
    const idx = happinessIndex(s.mean);
    y += wide ? 8 : 18;
    parts.push(text(pad, y + 10, wide ? 44 : 56, serif, "#1f1d1a", String(idx), 600));
    const usual = d.usual === null ? tr(l, "legend.index") : tr(l, "card.index", { u: d.usual, d: `${idx - d.usual >= 0 ? "+" : ""}${idx - d.usual}` });
    parts.push(text(pad + (wide ? 64 : 82), y + 4, wide ? 22 : 28, sans, "#615b52", usual));
    // stacked bar + labels with colour dots (no emoji: the server has no emoji font)
    const barY = wide ? H - 190 : mapBox.y + mapBox.h + 36;
    const order = s.shares.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v);
    let x = pad;
    for (const o of order) { const w = o.v * textW; parts.push(`<rect x="${x.toFixed(1)}" y="${barY}" width="${w.toFixed(1)}" height="22" fill="${MOODS[o.i].color}"/>`); x += w; }
    let lx = pad, ly = barY + (wide ? 52 : 62);
    const fs = wide ? 20 : 26;
    for (const o of order.slice(0, wide ? 4 : 5)) {
      const label = `${moodName(o.i, l)} ${Math.round(o.v * 100)} %`;
      const w = label.length * fs * 0.52 + 22;
      if (lx + w > pad + textW) { lx = pad; ly += wide ? 30 : 38; }
      parts.push(`<circle cx="${lx + 7}" cy="${ly - fs * 0.32}" r="7" fill="${MOODS[o.i].color}"/>`);
      parts.push(text(lx + 20, ly, fs, sans, "#1f1d1a", label));
      lx += w + 16;
    }
    const source = tr(l, d.kind === "live" ? "card.sourceLive" : "card.sourceProto");
    parts.push(text(pad, H - (wide ? 40 : 52), wide ? 17 : 22, sans, "#615b52", tr(l, "card.foot", { n: fmtN(s.n, l), source })));
  }
  if (d.kind === "seeded") {
    const label = tr(l, "embed.preview").toUpperCase();
    parts.push(`<rect x="${W - pad - label.length * 13 - 24}" y="${pad - 22}" width="${label.length * 13 + 24}" height="40" rx="20" fill="#1f3a34"/>`);
    parts.push(text(W - pad - label.length * 13 - 12, pad + 5, 20, sans, "#f6f2ea", label, 600));
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join("")}</svg>`;
}

// ---------- PNG rendering (resvg WASM) ----------
type Resvg = typeof import("@resvg/resvg-wasm");
let resvg: Promise<Resvg> | null = null;
let fonts: Uint8Array[] | null = null;
async function loadResvg(): Promise<Resvg> {
  resvg ??= (async () => {
    const mod = await import("@resvg/resvg-wasm");
    const wasm = (await import("@resvg/resvg-wasm/index_bg.wasm")).default as WebAssembly.Module;
    await mod.initWasm(wasm);
    return mod;
  })();
  return resvg;
}
async function loadFonts(): Promise<Uint8Array[]> {
  if (fonts) return fonts;
  const files = await Promise.all([import("./fonts/Fraunces-SemiBold.ttf"), import("./fonts/IBMPlexSans-Regular.ttf"), import("./fonts/IBMPlexSans-SemiBold.ttf")]);
  fonts = files.map((f) => new Uint8Array(f.default as ArrayBuffer));
  return fonts;
}

export async function renderPng(svg: string): Promise<Uint8Array> {
  const [{ Resvg }, fontBuffers] = await Promise.all([loadResvg(), loadFonts()]);
  const r = new Resvg(svg, { font: { fontBuffers, loadSystemFonts: false, defaultFontFamily: "IBM Plex Sans" }, imageRendering: 1, shapeRendering: 2 });
  return r.render().asPng();
}

// ---------- route ----------
const FORMATS = new Set<CardFormat>(["x", "square", "portrait"]);

export async function serveCard(req: Request, env: Env, url: URL, ctx?: ExecutionContext): Promise<Response> {
  const m = /^\/card\/([a-z-]+)\.png$/.exec(url.pathname);
  if (!m || !CITIES.some((c) => c.id === m[1])) return new Response("Not found", { status: 404 });
  if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  const fmt = (url.searchParams.get("format") ?? "x") as CardFormat;
  const langParam = url.searchParams.get("lang") ?? "en";
  if (!FORMATS.has(fmt) || !isLang(langParam)) return new Response("Bad request", { status: 400 });
  const cityId = m[1];
  const snap = await latestSnapshot(env, cityId);
  const d = cardData(cityId, langParam, snap, env.CARD_SEEDED_FALLBACK === "true");
  const etag = `"${d.version}-${fmt}-${d.lang}"`;
  const headers = new Headers({
    "content-type": "image/png",
    "cache-control": d.kind === "live" ? "public, max-age=300" : "public, max-age=600",
    etag,
    "x-content-type-options": "nosniff",
    "x-card-kind": d.kind,
    "access-control-allow-origin": "*",
  });
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  const key = `cards/${cityId}/${d.version}/${fmt}-${d.lang}.png`;
  const cached = await env.SNAPSHOTS.get(key);
  if (cached) return new Response(req.method === "HEAD" ? null : cached.body, { headers });
  const png = await renderPng(cardSvg(d, fmt));
  const put = env.SNAPSHOTS.put(key, png, { httpMetadata: { contentType: "image/png" } });
  if (ctx) ctx.waitUntil(put); else await put;
  return new Response(req.method === "HEAD" ? null : png, { headers });
}
