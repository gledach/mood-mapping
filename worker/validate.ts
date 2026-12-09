import { isValidCell, getResolution, cellToLatLng, greatCircleDistance, UNITS } from "h3-js";
import { CITIES, MOODS, PLACE_IDS, REASON_IDS, RES } from "../src/config";

/**
 * Strict schema for a mood submission. Every value is an enum or an H3 id; there is no free text and no coordinates.
 * Unknown fields are rejected so nothing extra (lat, lng, comment, …) can ever be smuggled in.
 */
export interface MoodSubmission {
  city: string;
  cell: string; // '' = city-wide
  mood: string;
  place_type: string; // '' = not given
  reasons: string[];
  turnstile_token: string;
}

export type ValidationResult = { ok: true; value: MoodSubmission } | { ok: false; error: string };

const ALLOWED = new Set(["city", "cell", "mood", "place_type", "reasons", "turnstile_token"]);
const MOOD_IDS = new Set(MOODS.map((m) => m.id));
const PLACES = new Set<string>(PLACE_IDS);
const REASONS_SET = new Set<string>(REASON_IDS);
const CELL_RE = /^8[0-9a-f]{14}$/;

export function validateSubmission(body: unknown): ValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, error: "body_not_object" };
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!ALLOWED.has(k)) return { ok: false, error: "unknown_field" };

  const city = CITIES.find((c) => c.id === b.city);
  if (!city) return { ok: false, error: "invalid_city" };

  if (typeof b.mood !== "string" || !MOOD_IDS.has(b.mood)) return { ok: false, error: "invalid_mood" };

  let cell = "";
  if (b.cell !== undefined && b.cell !== "" && b.cell !== null) {
    if (typeof b.cell !== "string" || !CELL_RE.test(b.cell) || !isValidCell(b.cell)) return { ok: false, error: "invalid_cell" };
    if (getResolution(b.cell) !== RES) return { ok: false, error: "invalid_cell_resolution" };
    const km = greatCircleDistance(cellToLatLng(b.cell), [city.lat, city.lng], UNITS.km);
    if (km > city.radiusKm) return { ok: false, error: "cell_outside_city" };
    cell = b.cell;
  }

  let place = "";
  if (b.place_type !== undefined && b.place_type !== "" && b.place_type !== null) {
    if (typeof b.place_type !== "string" || !PLACES.has(b.place_type)) return { ok: false, error: "invalid_place_type" };
    place = b.place_type;
  }

  let reasons: string[] = [];
  if (b.reasons !== undefined && b.reasons !== null) {
    if (!Array.isArray(b.reasons) || b.reasons.length > 2) return { ok: false, error: "invalid_reasons" };
    if (!b.reasons.every((r) => typeof r === "string" && REASONS_SET.has(r))) return { ok: false, error: "invalid_reasons" };
    if (new Set(b.reasons).size !== b.reasons.length) return { ok: false, error: "duplicate_reasons" };
    reasons = b.reasons as string[];
  }

  if (typeof b.turnstile_token !== "string" || b.turnstile_token.length < 1 || b.turnstile_token.length > 2048)
    return { ok: false, error: "missing_turnstile_token" };

  return { ok: true, value: { city: city.id, cell, mood: b.mood, place_type: place, reasons, turnstile_token: b.turnstile_token } };
}
