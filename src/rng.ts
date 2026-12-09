/** Deterministic PRNG (mulberry32). Same seed => same fake dataset on every device. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stochastic rounding keeps expected totals while producing integers. */
export function sround(x: number, rnd: () => number): number {
  const f = Math.floor(x);
  return f + (rnd() < x - f ? 1 : 0);
}
