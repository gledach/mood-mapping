import { latLngToCell, gridDisk, cellToLatLng, greatCircleDistance, UNITS } from "h3-js";
import { M, MOODS, P, R, RES } from "./config";
import { mulberry32, sround } from "./rng";

/**
 * FAKE, SEEDED aggregate data for the prototype.
 * Shape mirrors the concept's counters-only model: numbers keyed by cell, weekday, hour, mood (and place type
 * at city level, reasons at city level). There is no per-person row anywhere.
 */

export const SLOT = 24 * M; // per weekday
export const CELL_LEN = 7 * 24 * M;
export const idx = (d: number, h: number, m: number) => (d * 24 + h) * M + m;
export const pidx = (d: number, h: number, p: number, m: number) => ((d * 24 + h) * P + p) * M + m;

export interface CellData {
  id: string; // H3 res 8
  area: string; // nearest seeded neighbourhood, used for readable labels (never a named venue)
  counts: ArrayLike<number>; // [7][24][M]
}

export interface CityData {
  id: string;
  name: string;
  country: string;
  center: [number, number]; // lng, lat
  zoom: number;
  cells: CellData[];
  /** Shares submitted with the city picker only (no cell). Counted at city level. */
  cityWide: ArrayLike<number>; // [7][24][M]
  /** City-level only: mood x place type. */
  placeCounts: ArrayLike<number>; // [7][24][P][M]
  /** City-level only: mood x reason (last 4 weeks). */
  reasonCounts: ArrayLike<number>; // [M][R]
}

interface District {
  name: string;
  lat: number;
  lng: number;
  ring: number; // H3 k-ring radius
  density: number; // relative activity
  bias: Partial<Record<string, number>>; // additive mood weights
}

const BASE: Record<string, number> = {
  joyful: 8, energised: 9, content: 18, connected: 7, calm: 12, okay: 12, tired: 12, annoyed: 7, stressed: 8, low: 5,
};

const PARK = { calm: 12, content: 6, joyful: 5, connected: 3, stressed: -5, annoyed: -3 };
const BUSY = { stressed: 5, annoyed: 5, energised: 3, calm: -5 };

const MUNICH: District[] = [
  { name: "Altstadt", lat: 48.1374, lng: 11.5755, ring: 2, density: 1.6, bias: { ...BUSY, energised: 6, joyful: 2 } },
  { name: "Hauptbahnhof", lat: 48.1403, lng: 11.5600, ring: 1, density: 1.4, bias: { ...BUSY, tired: 4 } },
  { name: "Maxvorstadt", lat: 48.1500, lng: 11.5700, ring: 2, density: 1.5, bias: { energised: 5, stressed: 4, tired: 3 } },
  { name: "Schwabing", lat: 48.1640, lng: 11.5850, ring: 3, density: 1.3, bias: { joyful: 4, connected: 4, content: 3 } },
  { name: "Englischer Garten", lat: 48.1590, lng: 11.6010, ring: 2, density: 1.3, bias: { ...PARK, calm: 16 } },
  { name: "Isar & Flaucher", lat: 48.1110, lng: 11.5560, ring: 2, density: 1.0, bias: { ...PARK, joyful: 7 } },
  { name: "Glockenbach", lat: 48.1300, lng: 11.5700, ring: 2, density: 1.3, bias: { connected: 7, joyful: 5, content: 2 } },
  { name: "Haidhausen", lat: 48.1290, lng: 11.5960, ring: 2, density: 1.1, bias: { content: 5, connected: 3 } },
  { name: "Werksviertel", lat: 48.1260, lng: 11.6100, ring: 1, density: 1.0, bias: { energised: 7, joyful: 4 } },
  { name: "Westend", lat: 48.1350, lng: 11.5380, ring: 2, density: 0.9, bias: { okay: 3, content: 2 } },
  { name: "Neuhausen", lat: 48.1550, lng: 11.5300, ring: 2, density: 0.9, bias: { content: 4, calm: 2 } },
  { name: "Nymphenburg", lat: 48.1580, lng: 11.5030, ring: 2, density: 0.7, bias: { ...PARK } },
  { name: "Olympiapark", lat: 48.1740, lng: 11.5500, ring: 2, density: 0.9, bias: { ...PARK, energised: 6 } },
  { name: "Sendling", lat: 48.1180, lng: 11.5420, ring: 2, density: 0.8, bias: { okay: 3, tired: 2 } },
  { name: "Giesing", lat: 48.1100, lng: 11.5850, ring: 2, density: 0.8, bias: { okay: 2, connected: 2, annoyed: 2 } },
  { name: "Bogenhausen", lat: 48.1500, lng: 11.6150, ring: 2, density: 0.7, bias: { calm: 4, content: 4 } },
  { name: "Westpark", lat: 48.1210, lng: 11.5200, ring: 1, density: 0.6, bias: { ...PARK } },
  { name: "Milbertshofen", lat: 48.1830, lng: 11.5700, ring: 2, density: 0.6, bias: { stressed: 3, tired: 3 } },
  { name: "Moosach", lat: 48.1800, lng: 11.5100, ring: 2, density: 0.45, bias: { okay: 4 } },
  { name: "Pasing", lat: 48.1490, lng: 11.4620, ring: 2, density: 0.6, bias: { okay: 2, tired: 2 } },
  { name: "Laim", lat: 48.1370, lng: 11.5040, ring: 1, density: 0.55, bias: { okay: 3 } },
  { name: "Freimann", lat: 48.2000, lng: 11.6000, ring: 2, density: 0.35, bias: { tired: 3, okay: 2 } },
  { name: "Riem", lat: 48.1300, lng: 11.6900, ring: 2, density: 0.4, bias: { calm: 3, content: 3 } },
  { name: "Neuperlach", lat: 48.1000, lng: 11.6450, ring: 2, density: 0.5, bias: { okay: 4, tired: 3, low: 1 } },
  { name: "Trudering", lat: 48.1200, lng: 11.6600, ring: 2, density: 0.35, bias: { content: 3, calm: 2 } },
  { name: "Hadern", lat: 48.1150, lng: 11.4800, ring: 2, density: 0.35, bias: { calm: 2, okay: 2 } },
  { name: "Obergiesing", lat: 48.0950, lng: 11.6000, ring: 2, density: 0.45, bias: { okay: 3 } },
];

const STARNBERG: District[] = [
  { name: "Seepromenade", lat: 47.9985, lng: 11.3440, ring: 1, density: 1.4, bias: { ...PARK, calm: 18, connected: 4 } },
  { name: "Starnberg Mitte", lat: 48.0020, lng: 11.3420, ring: 1, density: 1.0, bias: { content: 4, okay: 3 } },
  { name: "Söcking", lat: 47.9930, lng: 11.3150, ring: 1, density: 0.6, bias: { calm: 4, content: 3 } },
  { name: "Percha", lat: 48.0130, lng: 11.3620, ring: 1, density: 0.5, bias: { calm: 3, okay: 2 } },
  { name: "Perchting", lat: 47.9800, lng: 11.2980, ring: 1, density: 0.3, bias: { calm: 4 } },
  { name: "Leutstetten", lat: 48.0300, lng: 11.3600, ring: 1, density: 0.25, bias: { ...PARK } },
];

// Activity by hour (relative), weekdays vs weekends.
const ACT_WD = [0.2, 0.1, 0.05, 0.05, 0.1, 0.3, 0.8, 1.6, 2.0, 1.4, 1.0, 1.1, 1.5, 1.3, 1.0, 1.0, 1.2, 1.6, 1.9, 1.8, 1.5, 1.1, 0.7, 0.4];
const ACT_WE = [0.4, 0.3, 0.15, 0.05, 0.05, 0.1, 0.2, 0.4, 0.8, 1.3, 1.6, 1.7, 1.8, 1.8, 1.7, 1.6, 1.6, 1.6, 1.7, 1.6, 1.4, 1.2, 0.9, 0.6];

export function activity(d: number, h: number): number {
  return (d >= 5 ? ACT_WE : ACT_WD)[h] * (d === 4 && h >= 17 ? 1.25 : 1);
}

/** Mood multipliers by time: mornings tired, Friday evenings joyful, Sundays calm, Mondays stressed. */
export function timeEffect(d: number, h: number, mood: string): number {
  let f = 1;
  const weekday = d < 5;
  if (weekday && h >= 6 && h <= 9) f *= ({ tired: 1.8, stressed: 1.4, joyful: 0.7, calm: 0.8 } as Record<string, number>)[mood] ?? 1;
  if (h >= 12 && h <= 14) f *= mood === "content" ? 1.25 : 1;
  if (h >= 18 && h <= 22) f *= ({ connected: 1.5, joyful: 1.3, calm: 1.15, stressed: 0.7 } as Record<string, number>)[mood] ?? 1;
  if ((d === 4 && h >= 16) || d === 5) f *= ({ joyful: 1.5, energised: 1.3, stressed: 0.7 } as Record<string, number>)[mood] ?? 1;
  if (d === 6) f *= ({ calm: 1.6, tired: 1.2, stressed: 0.6, content: 1.2 } as Record<string, number>)[mood] ?? 1;
  if (d === 0) f *= ({ stressed: 1.3, annoyed: 1.2 } as Record<string, number>)[mood] ?? 1;
  if (h >= 23 || h <= 4) f *= ({ tired: 2, low: 1.3, energised: 0.6 } as Record<string, number>)[mood] ?? 1;
  return f;
}

// Place type weights by time (index = PLACE_TYPES order).
function placeWeights(d: number, h: number): number[] {
  const we = d >= 5;
  const work = !we && h >= 8 && h <= 17;
  return [
    h < 8 || h >= 21 ? 4 : 1.2, // Home
    work ? 4 : 0.3, // Work or study
    we && h >= 9 && h <= 18 ? 3 : 0.8, // Park
    (h >= 12 && h <= 14) || (h >= 18 && h <= 22) ? 2.4 : 0.8, // Café
    (!we && ((h >= 7 && h <= 9) || (h >= 16 && h <= 19))) ? 2.6 : 0.6, // Transit
    h >= 10 && h <= 19 && d !== 6 ? 1.2 : 0.2, // Shop
    (h >= 17 && h <= 21) || (we && h >= 8 && h <= 12) ? 1.2 : 0.3, // Sport
    h >= 18 && h <= 23 ? 1.1 : 0.2, // Culture
    we || h >= 18 ? 1.6 : 0.4, // Friends/family
    0.3, // Other
  ];
}

// Mood affinity per place type (multipliers).
const PLACE_MOOD: Record<number, Partial<Record<string, number>>> = {
  0: { calm: 1.3, tired: 1.4, content: 1.2, energised: 0.7 },
  1: { stressed: 1.8, annoyed: 1.3, energised: 1.2, calm: 0.6, joyful: 0.6 },
  2: { calm: 1.9, joyful: 1.5, content: 1.4, stressed: 0.4, annoyed: 0.5, low: 0.6 },
  3: { content: 1.5, connected: 1.6, joyful: 1.3, stressed: 0.6 },
  4: { annoyed: 1.9, tired: 1.4, stressed: 1.3, joyful: 0.5, calm: 0.6 },
  5: { okay: 1.4, energised: 1.1, annoyed: 1.1 },
  6: { energised: 2.2, joyful: 1.5, stressed: 0.4, low: 0.5 },
  7: { joyful: 1.7, connected: 1.4, energised: 1.3, stressed: 0.5 },
  8: { connected: 2.2, joyful: 1.6, content: 1.2, low: 0.6 },
  9: {},
};

// Reason affinity per mood (rows MOODS order, cols REASONS order).
const REASON_W: number[][] = [
  // Weather Friends Family Work Food Music Nature Traffic Sleep News Money
  [3, 4, 3, 1, 2, 3, 3, 0.2, 1, 0.5, 1], // joyful
  [2, 2, 1, 3, 1, 3, 2, 0.3, 1, 0.5, 0.5], // energised
  [2, 2, 3, 1.5, 3, 1.5, 2, 0.2, 2, 0.5, 1], // content
  [1, 5, 4, 0.5, 2, 1.5, 1, 0.1, 0.5, 0.3, 0.3], // connected
  [2, 1, 2, 0.5, 1, 2, 4, 0.2, 2, 0.3, 0.5], // calm
  [2, 1, 1, 2, 1, 0.5, 0.5, 1, 1.5, 1, 1], // okay
  [2, 0.5, 1, 3, 0.5, 0.3, 0.3, 1.5, 5, 0.5, 0.5], // tired
  [1.5, 0.5, 1, 3, 0.5, 0.3, 0.2, 5, 1, 2, 1.5], // annoyed
  [0.5, 0.5, 1.5, 5, 0.3, 0.2, 0.1, 2.5, 2, 2, 3], // stressed
  [3, 1, 1.5, 2, 0.3, 0.5, 0.3, 0.5, 2, 3, 2], // low
];

function moodWeights(bias: Partial<Record<string, number>>): number[] {
  return MOODS.map((m) => Math.max(0.5, BASE[m.id] + (bias[m.id] ?? 0)));
}

function normalize(a: number[]): number[] {
  const s = a.reduce((x, y) => x + y, 0);
  return a.map((x) => x / s);
}

function generateCity(
  id: string,
  name: string,
  country: string,
  center: [number, number],
  zoom: number,
  districts: District[],
  seed: number,
  scale: number,
  bg: { ring: number; weight: number; kmX: number; kmY: number },
): CityData {
  const rnd = mulberry32(seed);
  // 1. which cells exist and how active they are
  const weight = new Map<string, { w: number; area: string; aw: number; bias: Partial<Record<string, number>> }>();
  const add = (cell: string, w: number, area: string, bias: Partial<Record<string, number>>) => {
    const cur = weight.get(cell);
    if (!cur) weight.set(cell, { w, area, aw: w, bias });
    else {
      cur.w += w;
      if (w > cur.aw) Object.assign(cur, { area, aw: w, bias });
    }
  };
  const c0 = latLngToCell(center[1], center[0], RES);
  for (const cell of gridDisk(c0, bg.ring)) {
    const [lat, lng] = cellToLatLng(cell);
    const dx = (lng - center[0]) * 111 * Math.cos((lat * Math.PI) / 180);
    const dy = (lat - center[1]) * 111;
    if ((dx / bg.kmX) ** 2 + (dy / bg.kmY) ** 2 > 1) continue;
    add(cell, bg.weight * (0.4 + rnd()), "", {});
  }
  for (const dist of districts) {
    const dc = latLngToCell(dist.lat, dist.lng, RES);
    for (const cell of gridDisk(dc, dist.ring)) {
      const km = greatCircleDistance(cellToLatLng(cell), [dist.lat, dist.lng], UNITS.km);
      add(cell, dist.density * Math.exp(-km / (0.9 * (dist.ring + 0.6))), dist.name, dist.bias);
    }
  }
  // label background cells with the nearest district
  for (const [cell, v] of weight) {
    if (v.area) continue;
    let best = "", bd = Infinity;
    const ll = cellToLatLng(cell);
    for (const dist of districts) {
      const km = greatCircleDistance(ll, [dist.lat, dist.lng], UNITS.km);
      if (km < bd) [bd, best] = [km, dist.name];
    }
    v.area = best;
  }

  // 2. counts per cell
  let actSum = 0;
  for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) actSum += activity(d, h);
  const cityCells: CellData[] = [];
  const cityTotals = new Float64Array(CELL_LEN);
  const ids = [...weight.keys()].sort();
  // smooth, seeded spatial field (~5 km waves) so neighbouring hexes feel related instead of random
  const ph = [rnd() * 6.28, rnd() * 6.28, rnd() * 6.28];
  const field = (lat: number, lng: number) =>
    0.6 * Math.sin(lat * 125 + ph[0]) * Math.cos(lng * 90 + ph[1]) + 0.4 * Math.sin((lat + lng) * 70 + ph[2]);
  for (const cell of ids) {
    const v = weight.get(cell)!;
    const total = v.w * scale * (0.75 + 0.5 * rnd());
    const [clat, clng] = cellToLatLng(cell);
    const fv = field(clat, clng);
    const mw = moodWeights({ ...v.bias, calm: (v.bias.calm ?? 0) + 4 * fv, content: (v.bias.content ?? 0) + 4 * fv, stressed: (v.bias.stressed ?? 0) - 3 * fv, tired: (v.bias.tired ?? 0) - 2 * fv });
    const counts = new Uint16Array(CELL_LEN);
    for (let d = 0; d < 7; d++)
      for (let h = 0; h < 24; h++) {
        const slot = (total * activity(d, h)) / actSum;
        const p = normalize(MOODS.map((m, i) => mw[i] * timeEffect(d, h, m.id)));
        for (let m = 0; m < M; m++) {
          const n = sround(slot * p[m] * (0.7 + 0.6 * rnd()), rnd);
          counts[idx(d, h, m)] = n;
          cityTotals[idx(d, h, m)] += n;
        }
      }
    cityCells.push({ id: cell, area: v.area, counts });
  }

  // 3. city-picker-only shares (no cell): the default path, so a bit more than cell shares
  const cityWide = new Uint32Array(CELL_LEN);
  for (let i = 0; i < CELL_LEN; i++) cityWide[i] = sround(cityTotals[i] * 1.2 * (0.85 + 0.3 * rnd()), rnd);

  // 4. place types at city level (consistent with city mood totals)
  const placeCounts = new Uint32Array(7 * 24 * P * M);
  for (let d = 0; d < 7; d++)
    for (let h = 0; h < 24; h++) {
      const pw = placeWeights(d, h);
      for (let m = 0; m < M; m++) {
        const tot = cityTotals[idx(d, h, m)] + cityWide[idx(d, h, m)];
        const ws = normalize(pw.map((w, p) => w * (PLACE_MOOD[p][MOODS[m].id] ?? 1)));
        // ~60% of shares include a place type (it is optional)
        for (let p = 0; p < P; p++) placeCounts[pidx(d, h, p, m)] = sround(tot * 0.6 * ws[p], rnd);
      }
    }

  // 5. reasons at city level only (~45% add at least one reason)
  const reasonCounts = new Uint32Array(M * R);
  for (let m = 0; m < M; m++) {
    let tot = 0;
    for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) tot += cityTotals[idx(d, h, m)] + cityWide[idx(d, h, m)];
    const rw = normalize(REASON_W[m]);
    for (let r = 0; r < R; r++) reasonCounts[m * R + r] = sround(tot * 0.45 * rw[r] * (0.8 + 0.4 * rnd()), rnd);
  }

  return { id, name, country, center, zoom, cells: cityCells, cityWide, placeCounts, reasonCounts };
}

/** Neighbourhood labels for readable hex names (never venues). Used for seeded and live data. */
export const DISTRICTS: Record<string, { name: string; lat: number; lng: number }[]> = {
  munich: MUNICH.map(({ name, lat, lng }) => ({ name, lat, lng })),
  starnberg: STARNBERG.map(({ name, lat, lng }) => ({ name, lat, lng })),
};
export function areaName(cityId: string, cell: string): string {
  const ll = cellToLatLng(cell);
  let best = "", bd = Infinity;
  for (const d of DISTRICTS[cityId] ?? []) {
    const km = greatCircleDistance(ll, [d.lat, d.lng], UNITS.km);
    if (km < bd) [bd, best] = [km, d.name];
  }
  return best;
}

export const SEED = 20261209;

let cache: Record<string, CityData> | null = null;
export function getCities(): Record<string, CityData> {
  if (cache) return cache;
  cache = {
    munich: generateCity("munich", "Munich", "DE", [11.575, 48.139], 11.3, MUNICH, SEED, 220, { ring: 16, weight: 0.12, kmX: 11.5, kmY: 9 }),
    starnberg: generateCity("starnberg", "Starnberg", "DE", [11.338, 47.999], 12.6, STARNBERG, SEED + 1, 70, { ring: 4, weight: 0.08, kmX: 3, kmY: 3.2 }),
  };
  return cache;
}

/** Seeded world view: one dot per city; dots appear only once a city passes the threshold. */
export interface WorldCity { name: string; lng: number; lat: number; n: number; mean: number }
export function worldCities(): WorldCity[] {
  const rnd = mulberry32(SEED + 7);
  const list: [string, number, number, number][] = [
    ["Munich", 11.575, 48.139, 1],
    ["Starnberg", 11.338, 47.999, 0.08],
    ["Berlin", 13.405, 52.52, 0.6],
    ["Hamburg", 9.993, 53.551, 0.35],
    ["Vienna", 16.373, 48.208, 0.4],
    ["Zurich", 8.541, 47.377, 0.25],
    ["Sarajevo", 18.413, 43.856, 0.2],
    ["Ljubljana", 14.506, 46.056, 0.12],
    ["Paris", 2.352, 48.857, 0.3],
    ["Amsterdam", 4.904, 52.368, 0.22],
    ["Copenhagen", 12.568, 55.676, 0.18],
    ["Lisbon", -9.139, 38.722, 0.15],
    ["Barcelona", 2.173, 41.385, 0.2],
    ["London", -0.128, 51.507, 0.28],
    ["Stockholm", 18.069, 59.329, 0.1],
    ["New York", -74.006, 40.713, 0.12],
    ["Toronto", -79.383, 43.653, 0.05],
    ["Tokyo", 139.692, 35.69, 0.06],
    ["Sydney", 151.209, -33.869, 0.004],
    ["São Paulo", -46.633, -23.55, 0.003],
  ];
  return list.map(([name, lng, lat, f]) => ({
    name, lng, lat,
    n: Math.round(f * 4200 * (0.8 + 0.4 * rnd())),
    mean: 0.15 + rnd() * 0.65,
  }));
}
