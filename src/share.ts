import { cellToBoundary } from "h3-js";
import { MOODS } from "./config";
import { happinessIndex, type PublishedCell, type Summary } from "./aggregate";
import { fmtN, moodName, tr, type Lang } from "./i18n";

export type CardFormat = "x" | "square" | "portrait";
export const FORMATS: Record<CardFormat, [number, number]> = { x: [1200, 630], square: [1080, 1080], portrait: [1080, 1350] };

export interface CardInput {
  city: string;
  window: string; // human label of the time filter
  summary: Summary;
  usualIndex: number;
  cells: PublishedCell[];
  colorOf: (p: PublishedCell) => string;
  lang?: Lang;
  /** true when the numbers come from a real snapshot (unlocked city) */
  live?: boolean;
}

export function cardAltText(c: CardInput): string {
  const l = c.lang ?? "en";
  const top = c.summary.shares
    .map((s, i) => ({ s, i }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 3)
    .map((x) => `${moodName(x.i, l)} ${Math.round(x.s * 100)} %`)
    .join(", ");
  return tr(l, "card.alt", { city: c.city, mood: moodName(c.summary.dominant, l).toLowerCase(), window: c.window, i: happinessIndex(c.summary.mean), u: c.usualIndex, top, n: fmtN(c.summary.n, l) });
}

export async function drawCard(canvas: HTMLCanvasElement, fmt: CardFormat, c: CardInput): Promise<void> {
  const [W, H] = FORMATS[fmt];
  canvas.width = W;
  canvas.height = H;
  try {
    await Promise.all([document.fonts.load('600 64px "Fraunces"'), document.fonts.load('400 24px "IBM Plex Sans"'), document.fonts.load('600 24px "IBM Plex Sans"')]);
  } catch { /* fall back to system fonts */ }
  const ctx = canvas.getContext("2d")!;
  const serif = '"Fraunces", Georgia, serif';
  const sans = '"IBM Plex Sans", system-ui, sans-serif';
  ctx.fillStyle = "#f6f2ea";
  ctx.fillRect(0, 0, W, H);

  const wide = fmt === "x";
  const pad = wide ? 64 : 72;
  const mapBox = wide ? { x: W * 0.56, y: 60, w: W * 0.4, h: H - 120 } : { x: pad, y: fmt === "square" ? H * 0.44 : H * 0.42, w: W - pad * 2, h: fmt === "square" ? H * 0.36 : H * 0.36 };

  // hex mini-map from published cells (only published groups, never sub-k numbers)
  const pts = c.cells.flatMap((p) => cellToBoundary(p.id));
  if (pts.length) {
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    for (const [lat, lng] of pts) {
      minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
      minLng = Math.min(minLng, lng); maxLng = Math.max(maxLng, lng);
    }
    const kx = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
    const sx = mapBox.w / ((maxLng - minLng) * kx), sy = mapBox.h / (maxLat - minLat);
    const s = Math.min(sx, sy);
    const ox = mapBox.x + (mapBox.w - (maxLng - minLng) * kx * s) / 2;
    const oy = mapBox.y + (mapBox.h - (maxLat - minLat) * s) / 2;
    for (const p of c.cells) {
      const b = cellToBoundary(p.id);
      ctx.beginPath();
      b.forEach(([lat, lng], i) => {
        const x = ox + (lng - minLng) * kx * s, y = oy + (maxLat - lat) * s;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      });
      ctx.closePath();
      ctx.fillStyle = p.level === "hidden" ? "#e4dfd5" : c.colorOf(p);
      ctx.globalAlpha = p.level === "cell" ? 1 : 0.6;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "#f6f2ea";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  const m = MOODS[c.summary.dominant];
  const l = c.lang ?? "en";
  const idx = happinessIndex(c.summary.mean);
  const textW = wide ? W * 0.5 - pad : W - pad * 2;
  ctx.fillStyle = "#615b52";
  ctx.font = `600 ${wide ? 22 : 26}px ${sans}`;
  ctx.fillText("MOOD MAPPING  ·  " + c.window.toUpperCase(), pad, pad + 8);

  ctx.fillStyle = "#1f1d1a";
  const hSize = wide ? 58 : 76;
  ctx.font = `600 ${hSize}px ${serif}`;
  const lines = wrap(ctx, `${tr(l, "card.head", { city: c.city, mood: moodName(c.summary.dominant, l).toLowerCase() })} ${m.emoji}`, textW);
  let y = pad + 30 + hSize;
  for (const l of lines) { ctx.fillText(l, pad, y); y += hSize * 1.12; }

  // index vs usual
  y += wide ? 6 : 16;
  ctx.font = `600 ${wide ? 40 : 52}px ${serif}`;
  ctx.fillText(String(idx), pad, y + 10);
  const iw = ctx.measureText(String(idx)).width;
  ctx.font = `400 ${wide ? 22 : 28}px ${sans}`;
  ctx.fillStyle = "#615b52";
  const diff = idx - c.usualIndex;
  ctx.fillText(tr(l, "card.index", { u: c.usualIndex, d: `${diff >= 0 ? "+" : ""}${diff}` }), pad + iw + 14, y + 4);

  // stacked bar of moods (top 5 + rest)
  const barY = wide ? H - 190 : mapBox.y + mapBox.h + 36;
  const barW = textW;
  const order = c.summary.shares.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s);
  let x = pad;
  for (const o of order) {
    const w = o.s * barW;
    ctx.fillStyle = MOODS[o.i].color;
    ctx.fillRect(x, barY, w, 22);
    x += w;
  }
  ctx.font = `400 ${wide ? 20 : 26}px ${sans}`;
  ctx.fillStyle = "#1f1d1a";
  let lx = pad, ly = barY + (wide ? 52 : 62);
  for (const o of order.slice(0, wide ? 4 : 5)) {
    const label = `${MOODS[o.i].emoji} ${moodName(o.i, l)} ${Math.round(o.s * 100)} %`;
    const w = ctx.measureText(label).width;
    if (lx + w > pad + barW) { lx = pad; ly += wide ? 30 : 38; }
    ctx.fillText(label, lx, ly);
    lx += w + 22;
  }

  ctx.fillStyle = "#615b52";
  ctx.font = `400 ${wide ? 17 : 22}px ${sans}`;
  ctx.fillText(tr(l, "card.foot", { n: fmtN(c.summary.n, l), source: tr(l, c.live ? "card.sourceLive" : "card.sourceProto") }), pad, H - (wide ? 40 : 52));
}

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const words = text.split(" ");
  const out: string[] = [];
  let line = "";
  for (const w of words) {
    const t = line ? line + " " + w : w;
    if (ctx.measureText(t).width > max && line) { out.push(line); line = w; } else line = t;
  }
  if (line) out.push(line);
  return out;
}
