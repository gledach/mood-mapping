import { cellToParent } from "h3-js";
import { M } from "../src/config";

/**
 * Differencing guard. See docs/DISCLOSURE.md for the reasoning.
 *
 * The four fixed windows (all, weekday mornings, evenings, weekend) are unions of five disjoint "atoms" of the
 * week. Anything a reader can compute by adding and subtracting published window numbers of one group is a sum
 * of whole atoms. So if every atom of a group is either empty or holds at least k shares, no combination of
 * published numbers can isolate fewer than k shares. The same rule applies to "the rest" (hidden hexes plus
 * shares without a location), which a reader can get as city total minus everything shown.
 *
 * At city level the hourly matrix and the 24 "right now" windows of the day are audited the same way, with the
 * atoms built from the hours that are not published individually.
 */

export const ATOMS = ["weekday-morning", "weekday-evening", "weekday-other", "weekend-evening", "weekend-other"] as const;
export const A = ATOMS.length;

/** Mon = 0. Mornings 07–09 on weekdays, evenings 18–22 every day, weekend = Sat + Sun. */
export function atomOf(d: number, h: number): number {
  const weekend = d >= 5;
  const evening = h >= 18 && h <= 22;
  if (weekend) return evening ? 3 : 4;
  if (h >= 7 && h <= 9) return 0;
  return evening ? 1 : 2;
}

/** Which atoms each fixed window is made of. */
export const WINDOW_ATOMS: Record<"all" | "mornings" | "evenings" | "weekend", number[]> = {
  all: [0, 1, 2, 3, 4],
  mornings: [0],
  evenings: [1, 3],
  weekend: [3, 4],
};

const EPS = 1e-9;
export const okCount = (n: number, k: number) => n <= EPS || n >= k - EPS;
export const atomsOk = (a: ArrayLike<number>, k: number) => Array.from(a).every((x) => okCount(x, k));
const total = (a: ArrayLike<number>) => Array.from(a).reduce((x, y) => x + y, 0);

/** [7][24][M] counters → share totals per atom. */
export function atomTotals(counts: ArrayLike<number>): number[] {
  const out = new Array(A).fill(0);
  for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) {
    const a = atomOf(d, h);
    const base = (d * 24 + h) * M;
    for (let m = 0; m < M; m++) out[a] += counts[base + m];
  }
  return out;
}

export type Level = "cell" | "r7" | "r6" | "hidden";
export interface Placement { level: Level; group: string | null }

/**
 * The day's hex layout, shared by all fixed windows: own hex if every atom is empty or >= k, otherwise merged
 * into the res-7 parent, then the res-6 parent (same atom rule for the merged group), otherwise hidden.
 * Finally "the rest" must pass the atom rule too; if it doesn't, the smallest shown group is hidden as well.
 */
export function stickyLayout(cells: { id: string; atoms: number[] }[], cityWideAtoms: number[], k: number): Map<string, Placement> {
  const out = new Map<string, Placement>();
  const atomsOf = new Map(cells.map((c) => [c.id, c.atoms]));
  const groupOk = (a: number[]) => atomsOk(a, k) && total(a) >= k - EPS;
  const sum = (ids: string[]) => ids.reduce((acc, id) => acc.map((x, i) => x + atomsOf.get(id)![i]), new Array(A).fill(0));

  let rest: string[] = [];
  for (const c of cells) {
    if (groupOk(c.atoms)) out.set(c.id, { level: "cell", group: c.id });
    else rest.push(c.id);
  }
  for (const [res, level] of [[7, "r7"], [6, "r6"]] as const) {
    const groups = new Map<string, string[]>();
    for (const id of rest) {
      const p = cellToParent(id, res);
      if (!groups.has(p)) groups.set(p, []);
      groups.get(p)!.push(id);
    }
    const next: string[] = [];
    for (const [p, members] of groups) {
      if (groupOk(sum(members))) for (const id of members) out.set(id, { level, group: p });
      else next.push(...members);
    }
    rest = next;
  }
  for (const id of rest) out.set(id, { level: "hidden", group: null });

  // the rest = hidden hexes + shares without a location, derivable as city minus everything shown
  for (;;) {
    const hidden = cells.filter((c) => out.get(c.id)!.level === "hidden").map((c) => c.id);
    const restAtoms = sum(hidden).map((x, i) => x + cityWideAtoms[i]);
    if (atomsOk(restAtoms, k)) break;
    const shown = new Map<string, string[]>();
    for (const c of cells) {
      const p = out.get(c.id)!;
      if (p.level === "hidden") continue;
      if (!shown.has(p.group!)) shown.set(p.group!, []);
      shown.get(p.group!)!.push(c.id);
    }
    if (!shown.size) break; // nothing left to merge; the city summary audit handles the city level
    const [, smallest] = [...shown.entries()].map(([g, ids]) => [total(sum(ids)), ids] as const).sort((a, b) => a[0] - b[0])[0];
    for (const id of smallest) out.set(id, { level: "hidden", group: null });
  }
  return out;
}

export interface CityWindow { key: string; hours: number[] } // hour slots d * 24 + h

/**
 * City level: decides which hourly cells (168) and which windows may be published together, so that no
 * combination of them isolates 1..k-1 shares. Greedy: each step hides one more hourly cell or drops one window.
 * The "all" window is never dropped (a city below k in total is not unlocked anyway).
 */
export function auditCity(hourTotals: number[], windows: CityWindow[], k: number): { hourly: boolean[]; windows: Set<string> } {
  const hourly = hourTotals.map((n) => n >= k - EPS);
  const active = windows.filter((w) => w.key === "all" || total(w.hours.map((s) => hourTotals[s])) >= k - EPS);
  const winTotal = (w: CityWindow) => total(w.hours.map((s) => hourTotals[s]));
  for (let guard = 0; guard < 1000; guard++) {
    const member = hourTotals.map(() => [] as number[]);
    active.forEach((w, wi) => w.hours.forEach((s) => member[s].push(wi)));
    // atoms of the unpublished hours, keyed by which active windows contain them
    const atoms = new Map<string, { sum: number; slots: number[] }>();
    for (let s = 0; s < hourTotals.length; s++) {
      if (hourly[s] || !member[s].length) continue;
      const sig = member[s].join(",");
      const a = atoms.get(sig) ?? { sum: 0, slots: [] };
      a.sum += hourTotals[s];
      a.slots.push(s);
      atoms.set(sig, a);
    }
    const bad = [...atoms.entries()].find(([, a]) => !okCount(a.sum, k));
    if (!bad) break;
    const [sig] = bad;
    // 1) hide the smallest published hour with the same signature (merges it into the atom)
    const same = hourTotals.map((n, s) => ({ n, s })).filter(({ s }) => hourly[s] && member[s].join(",") === sig).sort((a, b) => a.n - b.n)[0];
    if (same) { hourly[same.s] = false; continue; }
    // 2) drop the smallest window (other than "all") that separates this atom from the others
    const ids = sig.split(",").map(Number).map((i) => active[i]).filter((w) => w.key !== "all");
    if (ids.length) {
      const drop = ids.sort((a, b) => winTotal(a) - winTotal(b))[0];
      active.splice(active.indexOf(drop), 1);
      continue;
    }
    // 3) the atom lies only in "all": hide the smallest published hour anywhere
    const any = hourTotals.map((n, s) => ({ n, s })).filter(({ s }) => hourly[s]).sort((a, b) => a.n - b.n)[0];
    if (!any) break;
    hourly[any.s] = false;
  }
  return { hourly, windows: new Set(active.map((w) => w.key)) };
}

/** Reason counts: published only if the rest of that mood's group is also empty or >= k. */
export function reasonOk(reasonN: number, moodN: number, k: number): boolean {
  return reasonN >= k - EPS && okCount(moodN - reasonN, k);
}
