import { describe, it, expect } from "vitest";
import { latLngToCell, gridDisk, getResolution } from "h3-js";
import { CITIES, MOODS } from "../../src/config";
import { buildSnapshot, dayHour, RISK_WEIGHT } from "../../worker/snapshot";
import { applyQuarantine, type CounterRow } from "../../worker/quarantine";
import { hourLocal, addDays, patternRange } from "../../worker/time";
import { riskFor } from "../../worker/plausibility";

const munich = CITIES.find((c) => c.id === "munich")!;
const NOW = Date.parse("2026-12-09T13:20:00Z"); // Wed 14:20 Berlin
const centre = latLngToCell(48.139, 11.575, 8);

/** Synthetic counters: busy centre hexes, a thin ring, over the last 3 weeks (+ some today). */
function rows(opts: { busy?: number; thin?: number; risk?: number } = {}): CounterRow[] {
  const out: CounterRow[] = [];
  const busy = gridDisk(centre, 1);
  const thin = gridDisk(centre, 3).filter((c) => !gridDisk(centre, 2).includes(c));
  for (let day = 1; day <= 21; day++) {
    for (const h of [8, 12, 18]) {
      const hour = hourLocal(NOW - day * 86_400_000 + (h - 14) * 3_600_000, "Europe/Berlin");
      for (const c of busy) {
        out.push({ cell: c, hour_local: hour, mood: "calm", place_type: "park", risk: 0, n: opts.busy ?? 2 });
        out.push({ cell: c, hour_local: hour, mood: "stressed", place_type: "work", risk: opts.risk ?? 0, n: 1 });
      }
      if (day % 7 === 0) for (const c of thin) out.push({ cell: c, hour_local: hour, mood: "content", place_type: "", risk: 0, n: opts.thin ?? 1 });
      out.push({ cell: "", hour_local: hour, mood: "okay", place_type: "", risk: 0, n: 3 });
    }
  }
  const today = hourLocal(NOW - 2 * 3_600_000, "Europe/Berlin"); // a completed hour earlier today
  for (const c of busy) out.push({ cell: c, hour_local: today, mood: "joyful", place_type: "", risk: 0, n: 3 });
  return out;
}

describe("snapshot builder", () => {
  it("publishes nothing but progress while a city is collecting", () => {
    const { snapshot } = buildSnapshot({ city: munich, rows: rows(), reasons: [], now: NOW, k: 10, unlockAt: 100_000 });
    expect(snapshot.status).toBe("collecting");
    expect(snapshot.needed).toBeGreaterThan(0);
    expect(snapshot.windows).toEqual({});
    expect(snapshot.hourly).toBeNull();
    expect(snapshot.live).toBeNull();
  });

  it("counts today's shares toward unlock progress, rounded up to 5", () => {
    const today = hourLocal(NOW, "Europe/Berlin");
    const one = buildSnapshot({ city: munich, rows: [{ cell: "", hour_local: today, mood: "calm", place_type: "", risk: 0, n: 7 }], reasons: [], now: NOW, k: 10, unlockAt: 250 });
    expect(one.snapshot.needed).toBe(245); // 243 → 245
    const none = buildSnapshot({ city: munich, rows: [], reasons: [], now: NOW, k: 10, unlockAt: 250 });
    expect(none.snapshot.needed).toBe(250);
    expect(none.snapshot.needed % 5).toBe(0);
  });

  it("never publishes a number below k, and rolls thin hexes up to their parent", () => {
    const { snapshot } = buildSnapshot({ city: munich, rows: rows(), reasons: [], now: NOW, k: 10, unlockAt: 50 });
    expect(snapshot.status).toBe("unlocked");
    const all = snapshot.windows.all!;
    expect(all.cells.length).toBe(7);
    for (const c of all.cells) expect(c.n).toBeGreaterThanOrEqual(10);
    for (const a of all.areas) {
      expect(a.n).toBeGreaterThanOrEqual(10);
      expect([7, 6]).toContain(a.res);
    }
    // thin ring hexes never appear by id
    const thin = gridDisk(centre, 3).filter((c) => !gridDisk(centre, 2).includes(c));
    const json = JSON.stringify(snapshot);
    for (const t of thin) expect(json).not.toContain(t);
    for (const day of snapshot.hourly!) for (const s of day) if (s) expect(s.n).toBeGreaterThanOrEqual(10);
    // roll-up areas are parents, never a res-8 cell
    for (const a of all.areas) expect(getResolution(a.id)).toBe(a.res);
  });

  it("keeps today out of the 4-week pattern and compares today with a usual Wednesday", () => {
    const { snapshot } = buildSnapshot({ city: munich, rows: rows(), reasons: [], now: NOW, k: 10, unlockAt: 50 });
    const all = snapshot.windows.all!;
    expect(all.summary!.shares[MOODS.findIndex((m) => m.id === "joyful")]).toBe(0);
    expect(snapshot.today_vs_usual).not.toBeNull();
    expect(snapshot.today_vs_usual!.today).toBeGreaterThan(snapshot.today_vs_usual!.usual);
  });

  it("only ranks the happy end", () => {
    const { snapshot } = buildSnapshot({ city: munich, rows: rows(), reasons: [], now: NOW, k: 10, unlockAt: 50 });
    const all = snapshot.windows.all!;
    for (const a of all.happy_areas) expect(a.score).toBeGreaterThan(all.summary!.mean);
    expect(all.happy_places.map((p) => p.place)).toContain("park");
    expect(all.happy_places.map((p) => p.place)).not.toContain("work");
  });

  it("weights plausibility-flagged shares by half", () => {
    const clean = buildSnapshot({ city: munich, rows: rows(), reasons: [], now: NOW, k: 10, unlockAt: 50 }).snapshot.windows.all!.summary!;
    const risky = buildSnapshot({ city: munich, rows: rows({ risk: 1 }), reasons: [], now: NOW, k: 10, unlockAt: 50 }).snapshot.windows.all!.summary!;
    const stressed = MOODS.findIndex((m) => m.id === "stressed");
    expect(RISK_WEIGHT).toBe(0.5);
    expect(risky.shares[stressed]).toBeLessThan(clean.shares[stressed]);
    expect(risky.mean).toBeGreaterThan(clean.mean);
  });

  it("daily stickiness: the hex layout of every fixed window is identical all day, whatever arrives today", () => {
    const base = rows();
    const today = hourLocal(NOW, "Europe/Berlin").slice(0, 10);
    const runs = ["00:05", "09:40", "14:20", "23:55"].map((t, i) => {
      const now = Date.parse(`${today}T${t}:00+01:00`);
      // a burst of today's shares in thin hexes, growing over the day
      const extra: CounterRow[] = gridDisk(centre, 3).slice(0, 12).map((c) => ({ cell: c, hour_local: hourLocal(now, "Europe/Berlin"), mood: "low", place_type: "", risk: 0, n: 3 * (i + 1) }));
      return buildSnapshot({ city: munich, rows: [...base, ...extra], reasons: [], now, k: 10, unlockAt: 50 }).snapshot;
    });
    for (const key of ["all", "mornings", "evenings", "weekend"] as const) {
      const layout = (s: (typeof runs)[number]) => JSON.stringify({ cells: s.windows[key]!.cells, areas: s.windows[key]!.areas });
      for (const r of runs) expect(layout(r)).toBe(layout(runs[0]));
    }
    for (const r of runs) {
      expect(r.windows.now!.cells).toEqual([]);
      expect(r.windows.now!.areas).toEqual([]);
    }
  });

  it("the pattern covers the 28 full days before today, not a sliding 28×24 hours", () => {
    const { today, start, cutoff } = patternRange(NOW, "Europe/Berlin", 28);
    expect(today).toBe("2026-12-09");
    expect(start).toBe(addDays(today, -28));
    expect(cutoff).toBe("2026-11-11T00");
    const old: CounterRow[] = [
      { cell: centre, hour_local: "2026-11-11T08", mood: "calm", place_type: "", risk: 0, n: 22 },
      { cell: centre, hour_local: "2026-11-11T08", mood: "content", place_type: "", risk: 0, n: 18 },
    ];
    const tooOld: CounterRow[] = [{ cell: centre, hour_local: "2026-11-10T23", mood: "low", place_type: "", risk: 0, n: 40 }];
    const s = buildSnapshot({ city: munich, rows: [...old, ...tooOld], reasons: [], now: NOW, k: 10, unlockAt: 10 }).snapshot;
    expect(s.windows.all!.summary!.n).toBe(40);
    expect(s.windows.all!.summary!.dominant).toBe(MOODS.findIndex((m) => m.id === "calm"));
  });

  it("parses local hours into weekday and hour", () => {
    expect(dayHour("2026-12-09T14")).toEqual({ d: 2, h: 14, date: "2026-12-09" });
    expect(dayHour("2026-12-13T00")).toEqual({ d: 6, h: 0, date: "2026-12-13" });
  });
});

describe("outlier quarantine", () => {
  const usual = (cell: string): CounterRow[] =>
    Array.from({ length: 10 }, (_, i) => ({ cell, hour_local: `2026-12-0${(i % 8) + 1}T1${i % 10}`, mood: "low", place_type: "", risk: 0, n: 1 }));
  it("holds back a single-mood spike in one hex-hour", () => {
    const spike: CounterRow = { cell: centre, hour_local: "2026-12-09T02", mood: "low", place_type: "", risk: 0, n: 40 };
    const { rows: out, held } = applyQuarantine([...usual(centre), spike]);
    expect(held).toBeGreaterThan(30);
    expect(out.find((r) => r.hour_local === "2026-12-09T02")!.n).toBeLessThan(10);
  });
  it("releases it once varied contributions arrive", () => {
    const spike: CounterRow = { cell: centre, hour_local: "2026-12-09T02", mood: "low", place_type: "", risk: 0, n: 40 };
    const varied = ["calm", "content", "okay", "joyful", "tired"].map((mood) => ({ cell: centre, hour_local: "2026-12-09T02", mood, place_type: "", risk: 0, n: 3 }));
    expect(applyQuarantine([...usual(centre), spike, ...varied]).held).toBe(0);
  });
  it("leaves normal data untouched", () => {
    const r = usual(centre);
    expect(applyQuarantine(r)).toEqual({ rows: r, held: 0 });
  });
});

describe("plausibility", () => {
  it("flags a country or distance mismatch, never blocks", () => {
    expect(riskFor(munich, undefined)).toBe(0);
    expect(riskFor(munich, { country: "DE", latitude: "48.1", longitude: "11.6" })).toBe(0);
    expect(riskFor(munich, { country: "US", latitude: "40.7", longitude: "-74" })).toBe(1);
    expect(riskFor(munich, { country: "DE", latitude: "52.52", longitude: "13.40" })).toBe(1); // Berlin
    expect(riskFor(munich, { country: "T1" })).toBe(0); // Tor: unknown, not a mismatch
  });
});
