/** Public snapshot format (schema 2). Everything in here already passed k-anonymity; there is nothing below k. */
export type WindowKey = "all" | "now" | "mornings" | "evenings" | "weekend";
export const WINDOW_KEYS: WindowKey[] = ["all", "now", "mornings", "evenings", "weekend"];

export interface SnapSummary { n: number; mean: number; dominant: number; shares: number[] }

export interface SnapWindow {
  label: string;
  summary: SnapSummary | null;
  /** Res-8 hexes with >= k shares in the window. */
  cells: ({ id: string } & SnapSummary)[];
  /** Wider areas (res-7 / res-6 parent ids) that hold the merged remainder of thinner hexes. */
  areas: ({ id: string; res: 7 | 6 } & SnapSummary)[];
  happy_areas: { id: string; area: string; n: number; score: number; dominant: number }[];
  /** Place types: smoothed score and dominant mood only, no counts (see docs/DISCLOSURE.md). */
  happy_places: { place: string; score: number; dominant: number }[];
}

export interface Snapshot {
  schema: 2;
  city: string;
  version: string;
  generated_at: string;
  k: number;
  prior_m: number;
  window_days: number;
  unlock_at: number;
  status: "unlocked" | "collecting";
  /** Shares still needed before the live map opens (only while collecting). */
  needed: number;
  windows: Partial<Record<WindowKey, SnapWindow>>;
  /** City level by weekday (Mon = 0) and hour, null where fewer than k. */
  hourly: (SnapSummary | null)[][] | null;
  /** The last complete local hour, city level. */
  live: SnapSummary | null;
  today_vs_usual: { today: number; usual: number } | null;
  /** City level only, top reasons per mood id, each with >= k. */
  reasons: Record<string, { reason: string; n: number }[]>;
}
