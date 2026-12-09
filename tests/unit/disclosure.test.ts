import { describe, it, expect } from "vitest";
import { latLngToCell, gridDisk, cellToParent } from "h3-js";
import { CITIES, MOODS } from "../../src/config";
import { buildSnapshot, windowFilters } from "../../worker/snapshot";
import { A, atomOf, auditCity, reasonOk, stickyLayout, WINDOW_ATOMS } from "../../worker/disclosure";
import { hoursOf } from "../../src/aggregate";
import { hourLocal } from "../../worker/time";
import type { CounterRow } from "../../worker/quarantine";
import type { Snapshot } from "../../src/snapshot-types";

const munich = CITIES.find((c) => c.id === "munich")!;
const NOW = Date.parse("2026-12-09T13:20:00Z"); // Wed 14:20 Berlin
const centre = latLngToCell(48.139, 11.575, 8);
const K = 10;
const FIXED = ["all", "mornings", "evenings", "weekend"] as const;

/** Is the 0/1 vector `target` a linear combination of `rows`? (Gaussian elimination, small sizes) */
function inRowSpace(rows: number[][], target: number[]): boolean {
  const m = rows.map((r) => [...r]);
  const t = [...target];
  const n = t.length;
  let r = 0;
  const pivots: number[] = [];
  for (let c = 0; c < n && r < m.length; c++) {
    let p = -1;
    for (let i = r; i < m.length; i++) if (Math.abs(m[i][c]) > 1e-9) { p = i; break; }
    if (p < 0) continue;
    [m[r], m[p]] = [m[p], m[r]];
    for (let i = 0; i < m.length; i++) if (i !== r && Math.abs(m[i][c]) > 1e-9) {
      const f = m[i][c] / m[r][c];
      for (let j = 0; j < n; j++) m[i][j] -= f * m[r][j];
    }
    pivots.push(c);
    r++;
  }
  for (let i = 0; i < r; i++) {
    const c = pivots[i];
    if (Math.abs(t[c]) > 1e-9) { const f = t[c] / m[i][c]; for (let j = 0; j < n; j++) t[j] -= f * m[i][j]; }
  }
  return t.every((x) => Math.abs(x) < 1e-6);
}

/** Seeded random synthetic city: many hexes of varied density, all hours, some shares without location. */
function synthetic(seed: number): CounterRow[] {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const out: CounterRow[] = [];
  const cells = gridDisk(centre, 6);
  for (let day = 1; day <= 28; day++) {
    for (let h = 0; h < 24; h++) {
      const hour = hourLocal(NOW - day * 86_400_000 + (h - 14) * 3_600_000, "Europe/Berlin");
      for (const c of cells) {
        const dens = c === centre ? 0.9 : rnd() < 0.15 ? 0.35 : 0.02;
        if (rnd() < dens) out.push({ cell: c, hour_local: hour, mood: MOODS[Math.floor(rnd() * MOODS.length)].id, place_type: "", risk: 0, n: 1 + Math.floor(rnd() * 2) });
      }
      if (rnd() < 0.2) out.push({ cell: "", hour_local: hour, mood: MOODS[Math.floor(rnd() * MOODS.length)].id, place_type: "", risk: 0, n: 1 });
    }
  }
  return out;
}

/** True per-atom totals for any set of hexes (and the city-wide rows when cell === ""). */
function atomsFor(rows: CounterRow[], pick: (cell: string) => boolean): number[] {
  const out = new Array(A).fill(0);
  const today = hourLocal(NOW, "Europe/Berlin").slice(0, 10);
  for (const r of rows) {
    if (r.hour_local.startsWith(today) || !pick(r.cell)) continue;
    const [date, hh] = r.hour_local.split("T");
    const [y, m, d] = date.split("-").map(Number);
    const wd = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
    out[atomOf(wd, Number(hh))] += r.n;
  }
  return out;
}

/** Attacker: every atom union that can be computed from a group's published window numbers must be 0 or >= k. */
function assertNoGroupLeak(groupWindows: string[], atoms: number[]) {
  const rows = groupWindows.map((w) => Array.from({ length: A }, (_, a): number => (WINDOW_ATOMS[w as keyof typeof WINDOW_ATOMS].includes(a) ? 1 : 0)));
  for (let mask = 1; mask < 1 << A; mask++) {
    const ind = Array.from({ length: A }, (_, a) => ((mask >> a) & 1 ? 1 : 0));
    if (!inRowSpace(rows, ind)) continue;
    const v = ind.reduce((acc: number, x, a) => acc + x * atoms[a], 0);
    expect(v === 0 || v >= K, `derivable slice ${ind.join("")} = ${v}`).toBe(true);
  }
}

describe("atoms", () => {
  it("each fixed window is exactly the union of its atoms", () => {
    const wf = windowFilters(2, 14);
    for (const key of FIXED) {
      const f = wf[key].f;
      for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) {
        const inWindow = f.days[d] && hoursOf(f).includes(h);
        expect(WINDOW_ATOMS[key].includes(atomOf(d, h))).toBe(inWindow);
      }
    }
  });
});

describe("differencing guard", () => {
  it("the classic leak is closed: 12 shares overall, 11 of them in the evening", () => {
    const rows: CounterRow[] = [];
    // a busy neighbour keeps the city unlocked; the target hex has 11 evening shares and 1 at noon
    for (let day = 1; day <= 20; day++) {
      const at = (h: number) => hourLocal(NOW - day * 86_400_000 + (h - 14) * 3_600_000, "Europe/Berlin");
      for (const h of [8, 12, 19]) for (const mood of ["calm", "content", "okay"]) rows.push({ cell: centre, hour_local: at(h), mood, place_type: "", risk: 0, n: 2 });
    }
    const target = gridDisk(centre, 2).find((c) => cellToParent(c, 7) !== cellToParent(centre, 7))!;
    for (let i = 0; i < 11; i++) rows.push({ cell: target, hour_local: hourLocal(NOW - (i + 1) * 86_400_000 + 5 * 3_600_000, "Europe/Berlin"), mood: "calm", place_type: "", risk: 0, n: 1 });
    rows.push({ cell: target, hour_local: hourLocal(NOW - 2 * 86_400_000 - 2 * 3_600_000, "Europe/Berlin"), mood: "low", place_type: "", risk: 0, n: 1 });
    const s = buildSnapshot({ city: munich, rows, reasons: [], now: NOW, k: K, unlockAt: 50 }).snapshot;
    for (const key of FIXED) expect(s.windows[key]!.cells.map((c) => c.id)).not.toContain(target);
  });

  for (const seed of [1, 7, 42, 2026]) {
    it(`an attacker can't isolate fewer than k shares from one snapshot (synthetic city, seed ${seed})`, () => {
      const rows = synthetic(seed);
      const s: Snapshot = buildSnapshot({ city: munich, rows, reasons: [], now: NOW, k: K, unlockAt: 100 }).snapshot;
      expect(s.status).toBe("unlocked");
      // groups: own hexes and merged areas, as published across the fixed windows
      const groups = new Map<string, { windows: string[]; members: Set<string> }>();
      const hexOf = new Set<string>();
      for (const key of FIXED) {
        const w = s.windows[key]!;
        for (const c of w.cells) {
          hexOf.add(c.id);
          const g = groups.get(c.id) ?? { windows: [], members: new Set([c.id]) };
          g.windows.push(key);
          groups.set(c.id, g);
          expect(c.n).toBeGreaterThanOrEqual(K);
        }
        for (const a of w.areas) {
          const g = groups.get(a.id) ?? { windows: [], members: new Set<string>() };
          g.windows.push(key);
          groups.set(a.id, g);
          expect(a.n).toBeGreaterThanOrEqual(K);
        }
      }
      // area members = hexes under the parent that are not shown on their own (the layout is the same in every window)
      const allCells = [...new Set(rows.map((r) => r.cell).filter(Boolean))];
      for (const [id, g] of groups) if (!hexOf.has(id)) for (const c of allCells) if (!hexOf.has(c) && [7, 6].some((r) => cellToParent(c, r) === id)) g.members.add(c);
      // a hex can belong to at most one group
      const owner = new Map<string, string>();
      for (const [id, g] of groups) for (const c of g.members) {
        if (owner.has(c) && !hexOf.has(c)) {
          // a res-7 area wins over its res-6 grandparent
          const prev = owner.get(c)!;
          if (id.length && cellToParent(c, 7) === id) owner.set(c, id); else owner.set(c, prev);
        } else owner.set(c, id);
      }
      for (const [id, g] of groups) {
        const members = new Set([...g.members].filter((c) => owner.get(c) === id));
        assertNoGroupLeak(g.windows, atomsFor(rows, (c) => members.has(c)));
      }
      // the rest: city minus everything shown, derivable wherever the city summary is published
      const shown = new Set(owner.keys());
      const restWindows = FIXED.filter((key) => s.windows[key]!.summary);
      assertNoGroupLeak(restWindows, atomsFor(rows, (c) => !shown.has(c)));
    });
  }

  it("city level: hours that aren't published can't be recovered from window totals", () => {
    // weekday mornings are thin except one hour; the audit must not leave a 1..k-1 remainder
    const hourTotals = new Array(168).fill(0);
    for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) hourTotals[d * 24 + h] = 30;
    hourTotals[0 * 24 + 8] = 4; // Monday 08:00, thin
    const wf = windowFilters(2, 14);
    const slots = (key: keyof typeof wf) => wf[key].f.days.flatMap((on, d) => (on ? hoursOf(wf[key].f).map((h) => d * 24 + h) : []));
    const res = auditCity(hourTotals, FIXED.map((key) => ({ key, hours: slots(key) })), K);
    const published = (key: string) => res.windows.has(key);
    const unknownIn = (key: (typeof FIXED)[number]) => slots(key).filter((x) => !res.hourly[x]).reduce((a, x) => a + hourTotals[x], 0);
    for (const key of FIXED) if (published(key)) { const u = unknownIn(key); expect(u === 0 || u >= K).toBe(true); }
    expect(res.hourly[8]).toBe(false);
    expect(res.windows.has("all")).toBe(true);
  });

  it("the rest (hidden hexes + shares without a location) is never a 1..k-1 remainder", () => {
    const a = gridDisk(centre, 0)[0];
    const layout = stickyLayout([{ id: a, atoms: [20, 20, 20, 20, 20] }], [3, 0, 0, 0, 0], K);
    // 3 located-nowhere weekday-morning shares would be city − hex; so the hex must be hidden too
    expect(layout.get(a)!.level).toBe("hidden");
    const ok = stickyLayout([{ id: a, atoms: [20, 20, 20, 20, 20] }], [12, 0, 0, 0, 0], K);
    expect(ok.get(a)!.level).toBe("cell");
  });

  it("reasons are published only when the rest of the mood group is 0 or >= k", () => {
    expect(reasonOk(11, 12, K)).toBe(false); // 1 calm person without that reason
    expect(reasonOk(12, 12, K)).toBe(true);
    expect(reasonOk(12, 30, K)).toBe(true);
    expect(reasonOk(9, 30, K)).toBe(false);
  });

  it("place types carry no counts, the live pulse is the last complete hour", () => {
    const rows = synthetic(3);
    const at = hourLocal(NOW, "Europe/Berlin");
    for (let i = 0; i < 12; i++) rows.push({ cell: centre, hour_local: at, mood: "joyful", place_type: "park", risk: 0, n: 1 });
    const s = buildSnapshot({ city: munich, rows, reasons: [], now: NOW, k: K, unlockAt: 100 }).snapshot;
    for (const key of FIXED) for (const p of s.windows[key]!.happy_places) expect(Object.keys(p).sort()).toEqual(["dominant", "place", "score"]);
    expect(s.live).toBeNull(); // the 12 shares are in the current, incomplete hour
    expect(s.schema).toBe(2);
  });
});
