/**
 * Outlier quarantine (concept: "Outlier guard"). Stateless and recomputed on every snapshot run:
 * when one mood dominates a single hex-hour (or city-hour) far beyond that place's usual pattern, the excess is
 * held back. As soon as varied contributions arrive in that bucket the condition no longer holds and the
 * numbers are released automatically.
 */
export interface CounterRow { cell: string; hour_local: string; mood: string; place_type: string; risk: number; n: number }

export interface QuarantineOptions {
  /** Minimum count of the dominating mood in one bucket before we look at it. */
  minCell: number;
  minCity: number;
  /** Share of the bucket the mood must hold. */
  dominance: number;
  /** How many times the usual per-bucket count of that mood counts as a spike. */
  factor: number;
}
export const DEFAULT_Q: QuarantineOptions = { minCell: 8, minCity: 30, dominance: 0.8, factor: 4 };

export function applyQuarantine(rows: CounterRow[], o: QuarantineOptions = DEFAULT_Q): { rows: CounterRow[]; held: number } {
  // per place (cell or '' for city-wide): usual count per active hour bucket for each mood
  const bucketTotals = new Map<string, Map<string, number>>(); // `${cell}|${hour}` -> mood -> n
  for (const r of rows) {
    const k = r.cell + "|" + r.hour_local;
    if (!bucketTotals.has(k)) bucketTotals.set(k, new Map());
    const m = bucketTotals.get(k)!;
    m.set(r.mood, (m.get(r.mood) ?? 0) + r.n);
  }
  const placeMood = new Map<string, { sum: number }>(); // `${cell}|${mood}` -> total over window
  const placeBuckets = new Map<string, number>(); // cell -> number of active buckets
  for (const [k, moods] of bucketTotals) {
    const cell = k.split("|")[0];
    placeBuckets.set(cell, (placeBuckets.get(cell) ?? 0) + 1);
    for (const [mood, n] of moods) {
      const pk = cell + "|" + mood;
      placeMood.set(pk, { sum: (placeMood.get(pk)?.sum ?? 0) + n });
    }
  }
  const holds = new Map<string, number>(); // `${cell}|${hour}|${mood}` -> amount to hold
  let held = 0;
  for (const [k, moods] of bucketTotals) {
    const cell = k.split("|")[0];
    const total = [...moods.values()].reduce((a, b) => a + b, 0);
    for (const [mood, n] of moods) {
      const min = cell ? o.minCell : o.minCity;
      if (n < min || n / total < o.dominance) continue;
      const buckets = placeBuckets.get(cell) ?? 1;
      // usual = average per bucket of this mood at this place, excluding this bucket
      const usual = buckets > 1 ? ((placeMood.get(cell + "|" + mood)?.sum ?? 0) - n) / (buckets - 1) : 0;
      const expected = Math.max(2, Math.ceil(usual * o.factor));
      if (n <= expected) continue;
      holds.set(k + "|" + mood, n - expected);
      held += n - expected;
    }
  }
  if (!held) return { rows, held: 0 };
  const out: CounterRow[] = [];
  for (const r of rows) {
    const hk = r.cell + "|" + r.hour_local + "|" + r.mood;
    const h = holds.get(hk);
    if (!h) { out.push(r); continue; }
    const take = Math.min(h, r.n);
    holds.set(hk, h - take);
    if (r.n - take > 0) out.push({ ...r, n: r.n - take });
  }
  return { rows: out, held };
}
