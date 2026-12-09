import { cellToParent } from "h3-js";
import { M, MOODS, P, PRIOR_M, R } from "./config";
import { idx, pidx, type CellData, type CityData } from "./data";

/** Time window: inclusive hour range (wraps past midnight when from > to) plus a set of weekdays (Mon = 0). */
export interface TimeFilter {
  from: number;
  to: number;
  days: boolean[];
}

export const ALL_TIME: TimeFilter = { from: 0, to: 23, days: [true, true, true, true, true, true, true] };

export function hoursOf(f: TimeFilter): number[] {
  const out: number[] = [];
  if (f.from <= f.to) for (let h = f.from; h <= f.to; h++) out.push(h);
  else {
    for (let h = f.from; h < 24; h++) out.push(h);
    for (let h = 0; h <= f.to; h++) out.push(h);
  }
  return out;
}

/** Sum a [7][24][M] counter array over the filter. */
export function sumMoods(counts: ArrayLike<number>, f: TimeFilter): number[] {
  const out = new Array(M).fill(0);
  const hours = hoursOf(f);
  for (let d = 0; d < 7; d++) {
    if (!f.days[d]) continue;
    for (const h of hours) for (let m = 0; m < M; m++) out[m] += counts[idx(d, h, m)];
  }
  return out;
}

export interface Summary {
  n: number;
  mean: number; // mean pleasantness (-2..2)
  dominant: number; // mood index
  shares: number[];
}

export function summarize(moods: number[]): Summary {
  const n = moods.reduce((a, b) => a + b, 0);
  let s = 0, dominant = 0;
  for (let m = 0; m < M; m++) {
    s += moods[m] * MOODS[m].valence;
    if (moods[m] > moods[dominant]) dominant = m;
  }
  return { n, mean: n ? s / n : 0, dominant, shares: moods.map((x) => (n ? x / n : 0)) };
}

export function addMoods(a: number[], b: number[]): number[] {
  return a.map((x, i) => x + b[i]);
}

/** Concept formula (1): score = (n * cellMean + m * cityMean) / (n + m). */
export function shrinkScore(n: number, cellMean: number, cityMean: number, m = PRIOR_M): number {
  return (n * cellMean + m * cityMean) / (n + m);
}

export type Level = "cell" | "r7" | "r6" | "hidden";

export interface PublishedCell {
  id: string; // res-8 cell (geometry)
  area: string;
  level: Level;
  /** Group the numbers belong to: the cell itself, or its res-7 / res-6 parent residual. */
  groupId: string | null;
  /** Published summary, or null when below k (no number is ever shown below k). */
  summary: Summary | null;
}

/**
 * k-anonymity with roll-up (concept "Safety rules"):
 * 1. a res-8 cell is published when it has >= k contributions in the window;
 * 2. thin cells are merged into their res-7 parent (only the thin remainder, so nothing can be differenced);
 * 3. what is still thin is merged into the res-6 parent;
 * 4. anything left is only counted at city level and the hex shows "not enough yet" with no number.
 */
export function publish(cells: CellData[], f: TimeFilter, k: number, extra?: Map<string, number[]>): PublishedCell[] {
  const sums = new Map<string, number[]>();
  for (const c of cells) {
    let s = sumMoods(c.counts, f);
    const e = extra?.get(c.id);
    if (e) s = addMoods(s, e);
    sums.set(c.id, s);
  }
  const out = new Map<string, PublishedCell>();
  const thin: CellData[] = [];
  for (const c of cells) {
    const s = summarize(sums.get(c.id)!);
    if (s.n >= k) out.set(c.id, { id: c.id, area: c.area, level: "cell", groupId: c.id, summary: s });
    else thin.push(c);
  }
  let rest = thin;
  for (const [res, level] of [[7, "r7"], [6, "r6"]] as const) {
    const groups = new Map<string, CellData[]>();
    for (const c of rest) {
      const p = cellToParent(c.id, res);
      if (!groups.has(p)) groups.set(p, []);
      groups.get(p)!.push(c);
    }
    const next: CellData[] = [];
    for (const [p, members] of groups) {
      const total = members.reduce((acc, c) => addMoods(acc, sums.get(c.id)!), new Array(M).fill(0));
      const s = summarize(total);
      if (s.n >= k) for (const c of members) out.set(c.id, { id: c.id, area: c.area, level, groupId: p, summary: s });
      else next.push(...members);
    }
    rest = next;
  }
  for (const c of rest) out.set(c.id, { id: c.id, area: c.area, level: "hidden", groupId: null, summary: null });
  return cells.map((c) => out.get(c.id)!);
}

/** City-level summary: all cells plus city-picker-only shares. */
export function citySummary(city: CityData, f: TimeFilter, extraCity?: number[]): Summary {
  let tot = sumMoods(city.cityWide, f);
  for (const c of city.cells) tot = addMoods(tot, sumMoods(c.counts, f));
  if (extraCity) tot = addMoods(tot, extraCity);
  return summarize(tot);
}

export interface HappyArea {
  id: string;
  area: string;
  n: number;
  mean: number;
  score: number;
  dominant: number;
}

/**
 * Happy places leaderboard: only individually published hexes (level "cell"), smoothed score,
 * positive only (score above the city mean), at most `perArea` per neighbourhood so one park does not fill the list.
 */
export function happyAreas(pub: PublishedCell[], cityMean: number, top = 5, perArea = 1): HappyArea[] {
  const ranked = pub
    .filter((p) => p.level === "cell" && p.summary)
    .map((p) => ({
      id: p.id,
      area: p.area,
      n: p.summary!.n,
      mean: p.summary!.mean,
      dominant: p.summary!.dominant,
      score: shrinkScore(p.summary!.n, p.summary!.mean, cityMean),
    }))
    .filter((a) => a.score > cityMean)
    .sort((a, b) => b.score - a.score);
  const perAreaCount = new Map<string, number>();
  const out: HappyArea[] = [];
  for (const a of ranked) {
    const c = perAreaCount.get(a.area) ?? 0;
    if (c >= perArea) continue;
    perAreaCount.set(a.area, c + 1);
    out.push(a);
    if (out.length >= top) break;
  }
  return out;
}

export interface HappyPlaceType {
  place: number;
  n: number;
  mean: number;
  score: number;
  dominant: number;
}

/** Happiest place types at city level (mood + place type is only ever published per city). */
export function happyPlaceTypes(city: CityData, f: TimeFilter, k: number, cityMean: number, top = 5): HappyPlaceType[] {
  const hours = hoursOf(f);
  const res: HappyPlaceType[] = [];
  for (let p = 0; p < P; p++) {
    const moods = new Array(M).fill(0);
    for (let d = 0; d < 7; d++) {
      if (!f.days[d]) continue;
      for (const h of hours) for (let m = 0; m < M; m++) moods[m] += city.placeCounts[pidx(d, h, p, m)];
    }
    const s = summarize(moods);
    if (s.n < k) continue;
    res.push({ place: p, n: s.n, mean: s.mean, dominant: s.dominant, score: shrinkScore(s.n, s.mean, cityMean) });
  }
  return res.filter((r) => r.score > cityMean).sort((a, b) => b.score - a.score).slice(0, top);
}

/** Top reasons for a mood, city level only, only reasons with >= k. */
export function topReasons(city: CityData, mood: number, k: number, top = 3): { reason: number; n: number }[] {
  const out: { reason: number; n: number }[] = [];
  for (let r = 0; r < R; r++) out.push({ reason: r, n: city.reasonCounts[mood * R + r] });
  return out.filter((x) => x.n >= k).sort((a, b) => b.n - a.n).slice(0, top);
}

/** Diverging, colour-blind-safe scale for mean pleasantness (blue = low, sand = neutral, amber = high). */
const STOPS: [number, [number, number, number]][] = [
  [-0.6, [62, 92, 154]],
  [0.0, [150, 172, 205]],
  [0.3, [236, 228, 206]],
  [0.65, [242, 193, 78]],
  [1.0, [214, 120, 22]],
];
export function happinessColor(mean: number): string {
  if (mean <= STOPS[0][0]) return rgb(STOPS[0][1]);
  for (let i = 1; i < STOPS.length; i++) {
    const [x1, c1] = STOPS[i];
    const [x0, c0] = STOPS[i - 1];
    if (mean <= x1) {
      const t = (mean - x0) / (x1 - x0);
      return rgb(c0.map((v, j) => v + (c1[j] - v) * t) as [number, number, number]);
    }
  }
  return rgb(STOPS[STOPS.length - 1][1]);
}
export const HAPPINESS_STOPS = STOPS;
function rgb(c: [number, number, number]): string {
  return "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
}

/** Mix paper with a mood colour by intensity t (0..1) for single-mood view. */
export function mix(hexA: string, hexB: string, t: number): string {
  const a = [1, 3, 5].map((i) => parseInt(hexA.slice(i, i + 2), 16));
  const b = [1, 3, 5].map((i) => parseInt(hexB.slice(i, i + 2), 16));
  return rgb(a.map((v, i) => v + (b[i] - v) * Math.max(0, Math.min(1, t))) as [number, number, number]);
}

/** Map mean pleasantness (-2..2) to a friendly 0..100 index for labels. */
export function happinessIndex(mean: number): number {
  return Math.round(((mean + 2) / 4) * 100);
}
