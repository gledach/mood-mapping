import { describe, it, expect } from "vitest";
import { latLngToCell } from "h3-js";
import { validateSubmission } from "../../worker/validate";
import { hourLocal } from "../../worker/time";
import { MOODS, PLACE_IDS, PLACE_TYPES, REASON_IDS, REASONS } from "../../src/config";

const base = { city: "munich", mood: "calm", turnstile_token: "t" };

describe("submission schema", () => {
  it("accepts the minimal city-only share and normalises optional fields", () => {
    const r = validateSubmission(base);
    expect(r).toEqual({ ok: true, value: { city: "munich", cell: "", mood: "calm", place_type: "", reasons: [], turnstile_token: "t" } });
  });
  it("accepts every preset mood, place type and reason", () => {
    for (const m of MOODS) expect(validateSubmission({ ...base, mood: m.id }).ok).toBe(true);
    for (const p of PLACE_IDS) expect(validateSubmission({ ...base, place_type: p }).ok).toBe(true);
    for (const r of REASON_IDS) expect(validateSubmission({ ...base, reasons: [r] }).ok).toBe(true);
  });
  it("keeps API ids aligned with the UI labels", () => {
    expect(PLACE_IDS.length).toBe(PLACE_TYPES.length);
    expect(REASON_IDS.length).toBe(REASONS.length);
    expect(REASON_IDS).not.toContain("health");
  });
  it("accepts a res-8 cell inside the city and rejects one in Starnberg's centre for Munich", () => {
    expect(validateSubmission({ ...base, cell: latLngToCell(48.137, 11.575, 8) }).ok).toBe(true);
    expect(validateSubmission({ ...base, city: "starnberg", cell: latLngToCell(47.998, 11.344, 8) }).ok).toBe(true);
    expect(validateSubmission({ ...base, cell: latLngToCell(47.85, 11.2, 8) })).toEqual({ ok: false, error: "cell_outside_city" });
  });
  it("rejects anything that isn't a preset value", () => {
    expect(validateSubmission({ ...base, mood: "Calm" }).ok).toBe(false); // ids are case-sensitive
    expect(validateSubmission({ ...base, note: "x" })).toEqual({ ok: false, error: "unknown_field" });
    expect(validateSubmission({ ...base, reasons: "weather" })).toEqual({ ok: false, error: "invalid_reasons" });
    expect(validateSubmission({ ...base, cell: 123 })).toEqual({ ok: false, error: "invalid_cell" });
    expect(validateSubmission(null)).toEqual({ ok: false, error: "body_not_object" });
  });
});

describe("hour buckets", () => {
  it("uses the city's local hour, across daylight-saving changes", () => {
    expect(hourLocal(Date.parse("2026-12-09T13:30:00Z"), "Europe/Berlin")).toBe("2026-12-09T14");
    expect(hourLocal(Date.parse("2026-07-01T23:10:00Z"), "Europe/Berlin")).toBe("2026-07-02T01");
    expect(hourLocal(Date.parse("2026-03-29T01:30:00Z"), "Europe/Berlin")).toBe("2026-03-29T03");
  });
});
