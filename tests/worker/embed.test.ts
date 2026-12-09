import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { latLngToCell, gridDisk } from "h3-js";
import type { Env } from "../../worker/env";
import { keys } from "../../worker/publish";
import { _resetSnapshotCache } from "../../worker/snapshot-serve";
import { EMBED_CSS, embedHtml } from "../../worker/embed";
import { cardData } from "../../worker/card";
import type { Snapshot } from "../../src/snapshot-types";

const E = env as unknown as Env;
const ORIGIN = "https://mood.example";
const get = (path: string, init?: RequestInit) => exports.default.fetch(new Request(ORIGIN + path, init));
const centre = latLngToCell(48.139, 11.575, 8);
const summary = (n: number) => ({ n, mean: 0.6, dominant: 4, shares: [0.1, 0.05, 0.2, 0.05, 0.3, 0.1, 0.1, 0.03, 0.04, 0.03] });
const snap = (status: "unlocked" | "collecting"): Snapshot => ({
  schema: 2, city: "munich", version: "20261209T1300Z", generated_at: "2026-12-09T13:00:00Z", k: 10, prior_m: 50, window_days: 28,
  unlock_at: 250, status, needed: status === "unlocked" ? 0 : 85,
  windows: status === "unlocked" ? { all: { label: "all", summary: summary(400), cells: gridDisk(centre, 1).map((id) => ({ id, ...summary(40) })), areas: [], happy_areas: [], happy_places: [] } } : {},
  hourly: null, live: null, today_vs_usual: null, reasons: {},
});

/** Every absolute URL in the page points at our own origin: no third-party requests possible. */
function foreignUrls(html: string): string[] {
  return [...html.matchAll(/(?:https?:)?\/\/[^\s"'<>)]+/g)].map((m) => m[0]).filter((u) => !u.startsWith(ORIGIN));
}

describe("embed widget", () => {
  it("serves a framable, script-free, cookie-free page with seeded preview data", async () => {
    const res = await get("/embed/starnberg");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("x-frame-options")).toBeNull();
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("frame-ancestors 'self' https://moodmap.apsolut.dev https://*.apsolut.dev https://gledach.de https://www.gledach.de https://aleksandarperisic.com https://www.aleksandarperisic.com;");
    expect(csp).not.toContain("frame-ancestors *");
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain("unsafe-inline");
    const html = await res.text();
    expect(html).not.toMatch(/<script|<iframe|<img|<link|@import|url\(/i);
    expect(foreignUrls(html)).toEqual([]);
    expect(html).toContain("How Starnberg feels");
    expect(html).toContain("Demo data");
    expect(html).toContain(`href="${ORIGIN}/?city=starnberg&amp;lang=en"`);
    expect(html).toContain('rel="noopener"');
    // the CSP hash covers exactly the inline stylesheet
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(EMBED_CSS));
    expect(csp).toContain(`'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`);
    expect(html).toContain(`<style>${EMBED_CSS}</style>`);
  });

  it("shows live numbers only from an unlocked snapshot, in German on request", async () => {
    await E.SNAPSHOTS.put(keys.latest("munich"), JSON.stringify(snap("unlocked")), { customMetadata: { version: "20261209T1300Z" } });
    _resetSnapshotCache();
    const res = await get("/embed/munich?lang=de");
    const html = await res.text();
    expect(html).toContain('<html lang="de">');
    expect(html).toContain("So fühlt sich München");
    expect(html).toContain("Überwiegend Gelassen");
    expect(html).toContain("Aus 400 anonymen Einträgen");
    expect(html).toContain("Stand 09.12.2026, 14:00");
    expect(html).not.toContain("Demodaten");
    expect((html.match(/<polygon/g) ?? []).length).toBe(7);
    const etag = res.headers.get("etag")!;
    expect((await get("/embed/munich?lang=de", { headers: { "if-none-match": etag } })).status).toBe(304);
  });

  it("falls back to seeded preview data while collecting on the preview (numbers-free elsewhere, see card tests)", async () => {
    await E.SNAPSHOTS.put(keys.latest("munich"), JSON.stringify(snap("collecting")), { customMetadata: { version: "20261209T1305Z" } });
    _resetSnapshotCache();
    const html = await (await get("/embed/munich")).text();
    expect(html).toContain("Demo data");
  });

  it("without the preview fallback a collecting city shows no numbers at all", () => {
    const html = embedHtml(cardData("munich", "en", snap("collecting"), false), ORIGIN, null);
    expect(html).toContain("Collecting: 85 more shares until the live map opens.");
    expect(html.split("</style>")[1]).not.toMatch(/<polygon|%|Based on/);
  });

  it("rejects unknown cities and languages", async () => {
    expect((await get("/embed/berlin")).status).toBe(404);
    expect((await get("/embed/munich?lang=fr")).status).toBe(400);
    expect((await get("/embed/munich", { method: "POST" })).status).toBe(405);
  });
});
