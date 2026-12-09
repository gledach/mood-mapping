import { M, MOODS, P, PLACE_IDS, PRIOR_M, R, REASON_IDS, type City } from "../src/config";
import { CELL_LEN, idx, pidx, areaName, type CellData, type CityData } from "../src/data";
import { citySummary, happyAreas, happyPlaceTypes, happinessIndex, publish, summarize, topReasons, type Summary, type TimeFilter } from "../src/aggregate";
import type { SnapSummary, SnapWindow, Snapshot, WindowKey } from "../src/snapshot-types";
import { applyQuarantine, type CounterRow } from "./quarantine";
import { hourLocal, patternRange } from "./time";

export const WINDOW_DAYS = 28;
/** Shares flagged by the plausibility check count half in published numbers (k is applied after weighting). */
export const RISK_WEIGHT = 0.5;

const WD = [true, true, true, true, true, false, false];
const ALL7 = [true, true, true, true, true, true, true];

export function windowFilters(nowDay: number, nowHour: number): Record<WindowKey, { label: string; f: TimeFilter }> {
  return {
    all: { label: "Every day, all day", f: { from: 0, to: 23, days: ALL7 } },
    now: { label: "Around this hour on this weekday", f: { from: Math.max(0, nowHour - 1), to: Math.min(23, nowHour + 1), days: ALL7.map((_, i) => i === nowDay) } },
    mornings: { label: "Weekday mornings", f: { from: 7, to: 9, days: WD } },
    evenings: { label: "Evenings", f: { from: 18, to: 22, days: ALL7 } },
    weekend: { label: "Weekend", f: { from: 0, to: 23, days: [false, false, false, false, false, true, true] } },
  };
}

/** 'YYYY-MM-DDTHH' → weekday (Mon = 0) and hour. */
export function dayHour(hour: string): { d: number; h: number; date: string } {
  const [date, hh] = hour.split("T");
  const [y, m, d] = date.split("-").map(Number);
  return { d: (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7, h: Number(hh), date };
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
export function snapSummary(s: Summary): SnapSummary {
  return { n: Math.round(s.n), mean: r3(s.mean), dominant: s.dominant, shares: s.shares.map(r3) };
}

export interface ReasonRow { hour_local: string; mood: string; reason: string; n: number }

export interface BuildInput {
  city: City;
  rows: CounterRow[]; // mood_counts rows of the last WINDOW_DAYS (+ today)
  reasons: ReasonRow[];
  now: number;
  k: number;
  unlockAt: number;
}

export function buildSnapshot(inp: BuildInput): { snapshot: Snapshot; held: number } {
  const { city, now, k } = inp;
  const nowLocal = hourLocal(now, city.tz);
  const { d: nowDay, h: nowHour, date: today } = dayHour(nowLocal);
  const { start } = patternRange(now, city.tz, WINDOW_DAYS);
  // Daily stickiness: the pattern (and its quarantine) only sees the full days before today, so it is the same
  // on every run of the day. Today's shares get their own quarantine pass (with the pattern as context) and only
  // feed the city-level live pulse and "today vs usual".
  const inRange = inp.rows.filter((r) => r.hour_local.slice(0, 10) >= start);
  const patternQ = applyQuarantine(inRange.filter((r) => r.hour_local.slice(0, 10) < today));
  const allQ = applyQuarantine(inRange);
  const rows = [...patternQ.rows, ...allQ.rows.filter((r) => r.hour_local.startsWith(today))];
  const todayIn = inRange.filter((r) => r.hour_local.startsWith(today)).reduce((a, r) => a + r.n, 0);
  const todayKept = allQ.rows.filter((r) => r.hour_local.startsWith(today)).reduce((a, r) => a + r.n, 0);
  const held = patternQ.held + Math.max(0, todayIn - todayKept);

  // counters → the same [7][24][M] arrays the prototype uses (weighted by plausibility)
  const cells = new Map<string, Float64Array>();
  const cityWide = new Float64Array(CELL_LEN);
  const placeCounts = new Float64Array(7 * 24 * P * M);
  const moodIdx = new Map(MOODS.map((m, i) => [m.id, i]));
  const placeIdx = new Map<string, number>(PLACE_IDS.map((p, i) => [p, i]));
  const liveHours = new Set([nowLocal, hourLocal(now - 3_600_000, city.tz)]);
  const live = new Array(M).fill(0);
  const todayMoods = new Array(M).fill(0);
  let allShares = 0; // unlock progress counts today's shares too, so "N more shares" moves as people share
  const usualMoods = new Array(M).fill(0);
  for (const r of rows) {
    const m = moodIdx.get(r.mood);
    if (m === undefined) continue;
    const w = r.n * (r.risk ? RISK_WEIGHT : 1);
    allShares += w;
    const { d, h, date } = dayHour(r.hour_local);
    if (liveHours.has(r.hour_local)) live[m] += w;
    if (date === today) todayMoods[m] += w;
    else if (d === nowDay && h <= nowHour) usualMoods[m] += w;
    if (date === today) continue; // the 4-week pattern excludes today, which is shown separately
    if (r.cell) {
      if (!cells.has(r.cell)) cells.set(r.cell, new Float64Array(CELL_LEN));
      cells.get(r.cell)![idx(d, h, m)] += w;
    } else cityWide[idx(d, h, m)] += w;
    const p = placeIdx.get(r.place_type);
    if (p !== undefined) placeCounts[pidx(d, h, p, m)] += w;
  }
  const reasonCounts = new Float64Array(M * R);
  const reasonIdx = new Map<string, number>(REASON_IDS.map((x, i) => [x, i]));
  for (const r of inp.reasons) {
    const m = moodIdx.get(r.mood), ri = reasonIdx.get(r.reason);
    if (m !== undefined && ri !== undefined && !r.hour_local.startsWith(today)) reasonCounts[m * R + ri] += r.n;
  }
  const cellData: CellData[] = [...cells.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, counts]) => ({ id, area: areaName(city.id, id), counts }));
  const data: CityData = { id: city.id, name: city.name, country: city.country, center: [city.lng, city.lat], zoom: 11, cells: cellData, cityWide, placeCounts, reasonCounts };

  const wf = windowFilters(nowDay, nowHour);
  const total = Math.max(citySummary(data, wf.all.f).n, allShares);
  const unlocked = total >= inp.unlockAt;
  const version = new Date(now).toISOString().replace(/[-:]/g, "").slice(0, 13) + "Z";
  const base: Snapshot = {
    schema: 1, city: city.id, version, generated_at: new Date(now).toISOString(), k, prior_m: PRIOR_M, window_days: WINDOW_DAYS,
    unlock_at: inp.unlockAt, status: unlocked ? "unlocked" : "collecting", // rounded up to 5 so the public counter doesn't tick by exactly one share
    needed: unlocked ? 0 : Math.max(5, Math.ceil((inp.unlockAt - total) / 5) * 5),
    windows: {}, hourly: null, live: null, today_vs_usual: null, reasons: {},
  };
  if (!unlocked) return { snapshot: base, held };

  for (const key of Object.keys(wf) as WindowKey[]) {
    const { label, f } = wf[key];
    const s = citySummary(data, f);
    if (s.n < k) { base.windows[key] = { label, summary: null, cells: [], areas: [], happy_areas: [], happy_places: [] }; continue; }
    // "Right now" moves every hour, so its hex layout would change during the day. It is published for the
    // whole city only; the four fixed windows carry the hexes (concept: time filters at city level first).
    const pub = key === "now" ? [] : publish(cellData, f, k);
    const areas = new Map<string, { id: string; res: 7 | 6 } & SnapSummary>();
    for (const p of pub) if ((p.level === "r7" || p.level === "r6") && p.groupId && p.summary) areas.set(p.groupId, { id: p.groupId, res: p.level === "r7" ? 7 : 6, ...snapSummary(p.summary) });
    const win: SnapWindow = {
      label,
      summary: snapSummary(s),
      cells: pub.filter((p) => p.level === "cell" && p.summary).map((p) => ({ id: p.id, ...snapSummary(p.summary!) })),
      areas: [...areas.values()],
      happy_areas: happyAreas(pub, s.mean, 5).map((a) => ({ id: a.id, area: a.area, n: a.n, score: r3(a.score), dominant: a.dominant })),
      happy_places: happyPlaceTypes(data, f, k, s.mean, 5).map((p) => ({ place: PLACE_IDS[p.place], n: Math.round(p.n), score: r3(p.score), dominant: p.dominant })),
    };
    base.windows[key] = win;
  }

  base.hourly = Array.from({ length: 7 }, (_, d) =>
    Array.from({ length: 24 }, (_, h) => {
      const s = citySummary(data, { from: h, to: h, days: ALL7.map((_, i) => i === d) });
      return s.n >= k ? snapSummary(s) : null;
    }),
  );
  const ls = summarize(live);
  base.live = ls.n >= k ? snapSummary(ls) : null;
  const ts = summarize(todayMoods), us = summarize(usualMoods);
  base.today_vs_usual = ts.n >= k && us.n >= k ? { today: happinessIndex(ts.mean), usual: happinessIndex(us.mean) } : null;
  for (let m = 0; m < M; m++) {
    const top = topReasons(data, m, k, 3);
    if (top.length) base.reasons[MOODS[m].id] = top.map((t) => ({ reason: REASON_IDS[t.reason], n: Math.round(t.n) }));
  }
  return { snapshot: base, held };
}
