import { M, MOODS, P, PLACE_IDS, PRIOR_M, R, REASON_IDS, type City } from "../src/config";
import { CELL_LEN, idx, pidx, areaName, type CellData, type CityData } from "../src/data";
import { ALL_TIME, citySummary, happyAreas, happyPlaceTypes, happinessIndex, hoursOf, summarize, sumMoods, topReasons, type PublishedCell, type Summary, type TimeFilter } from "../src/aggregate";
import { atomTotals, auditCity, reasonOk, stickyLayout, type CityWindow, type Placement } from "./disclosure";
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
  // live pulse = the last complete hour, so it changes once an hour and a 5-minute diff can't isolate one share
  const liveHours = new Set([hourLocal(now - 3_600_000, city.tz)]);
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
    if (date === today && h < nowHour) todayMoods[m] += w; // completed hours only, same reason
    else if (date !== today && d === nowDay && h < nowHour) usualMoods[m] += w;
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
    schema: 2, city: city.id, version, generated_at: new Date(now).toISOString(), k, prior_m: PRIOR_M, window_days: WINDOW_DAYS,
    unlock_at: inp.unlockAt, status: unlocked ? "unlocked" : "collecting", // rounded up to 5 so the public counter doesn't tick by exactly one share
    needed: unlocked ? 0 : Math.max(5, Math.ceil((inp.unlockAt - total) / 5) * 5),
    windows: {}, hourly: null, live: null, today_vs_usual: null, reasons: {},
  };
  if (!unlocked) return { snapshot: base, held };

  // 1. the day's hex layout (sticky, shared by the fixed windows, atom rule against differencing)
  const layout = stickyLayout(cellData.map((c) => ({ id: c.id, atoms: atomTotals(c.counts) })), atomTotals(cityWide), k);
  // 2. city level: hourly matrix + fixed windows + the 24 "right now" windows of today, audited together
  const hourTotals = Array.from({ length: 168 }, (_, s) => citySummary(data, { from: s % 24, to: s % 24, days: ALL7.map((_, i) => i === Math.floor(s / 24)) }).n);
  const slots = (f: TimeFilter) => ALL7.flatMap((_, d) => (f.days[d] ? hoursOf(f).map((h) => d * 24 + h) : []));
  const cityWindows: CityWindow[] = (["all", "mornings", "evenings", "weekend"] as const).map((key) => ({ key, hours: slots(wf[key].f) }));
  for (let h = 0; h < 24; h++) cityWindows.push({ key: `now-${h}`, hours: slots(windowFilters(nowDay, h).now.f) });
  const audit = auditCity(hourTotals, cityWindows, k);

  for (const key of Object.keys(wf) as WindowKey[]) {
    const { label, f } = wf[key];
    const s = citySummary(data, f);
    const cityOk = audit.windows.has(key === "now" ? `now-${nowHour}` : key) && s.n >= k;
    // "Right now" moves every hour, so its hexes would change during the day: city level only.
    const pub = key === "now" ? [] : publishLayout(cellData, layout, f, k);
    const areas = new Map<string, { id: string; res: 7 | 6 } & SnapSummary>();
    for (const p of pub) if ((p.level === "r7" || p.level === "r6") && p.groupId && p.summary) areas.set(p.groupId, { id: p.groupId, res: p.level === "r7" ? 7 : 6, ...snapSummary(p.summary) });
    const mean = cityOk ? s.mean : citySummary(data, ALL_TIME).mean;
    base.windows[key] = {
      label,
      summary: cityOk ? snapSummary(s) : null,
      cells: pub.filter((p) => p.level === "cell" && p.summary).map((p) => ({ id: p.id, ...snapSummary(p.summary!) })),
      areas: [...areas.values()],
      happy_areas: happyAreas(pub, mean, 5).map((a) => ({ id: a.id, area: a.area, n: a.n, score: r3(a.score), dominant: a.dominant })),
      // place types: score and dominant mood only (no counts), and not for the hourly "right now" window
      happy_places: key === "now" || !cityOk ? [] : happyPlaceTypes(data, f, k, s.mean, 5).map((p) => ({ place: PLACE_IDS[p.place], score: r3(p.score), dominant: p.dominant })),
    };
  }

  base.hourly = Array.from({ length: 7 }, (_, d) =>
    Array.from({ length: 24 }, (_, h) => (audit.hourly[d * 24 + h] ? snapSummary(citySummary(data, { from: h, to: h, days: ALL7.map((_, i) => i === d) })) : null)),
  );
  const ls = summarize(live);
  base.live = ls.n >= k ? snapSummary(ls) : null;
  const ts = summarize(todayMoods), us = summarize(usualMoods);
  base.today_vs_usual = ts.n >= k && us.n >= k ? { today: happinessIndex(ts.mean), usual: happinessIndex(us.mean) } : null;
  const allMoods = sumMoods(cityWide, ALL_TIME).map((x, i) => x + cellData.reduce((a, c) => a + sumMoods(c.counts, ALL_TIME)[i], 0));
  for (let m = 0; m < M; m++) {
    const top = topReasons(data, m, k, 3).filter((t) => reasonOk(t.n, allMoods[m], k));
    if (top.length) base.reasons[MOODS[m].id] = top.map((t) => ({ reason: REASON_IDS[t.reason], n: Math.round(t.n) }));
  }
  return { snapshot: base, held };
}

/** Window values for the day's fixed layout. A group with no shares in this window is simply not shown. */
export function publishLayout(cells: CellData[], layout: Map<string, Placement>, f: TimeFilter, k: number): PublishedCell[] {
  const sums = new Map<string, number[]>();
  for (const c of cells) {
    const p = layout.get(c.id)!;
    if (p.level === "hidden") continue;
    const s = sumMoods(c.counts, f);
    const acc = sums.get(p.group!) ?? new Array(M).fill(0);
    sums.set(p.group!, acc.map((x, i) => x + s[i]));
  }
  return cells.map((c) => {
    const p = layout.get(c.id)!;
    const s = p.group ? summarize(sums.get(p.group)!) : null;
    if (!s || s.n < k) return { id: c.id, area: c.area, level: "hidden" as const, groupId: null, summary: null };
    return { id: c.id, area: c.area, level: p.level, groupId: p.group, summary: s };
  });
}
