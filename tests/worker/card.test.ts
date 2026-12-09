import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { latLngToCell, gridDisk } from "h3-js";
import type { Env } from "../../worker/env";
import { keys } from "../../worker/publish";
import { _resetSnapshotCache } from "../../worker/snapshot-serve";
import { cardData, cardSvg, cardAlt } from "../../worker/card";
import type { Snapshot } from "../../src/snapshot-types";

const E = env as unknown as Env;
const ORIGIN = "https://mood.example";
const get = (path: string, init?: RequestInit) => exports.default.fetch(new Request(ORIGIN + path, init));
const PNG = [0x89, 0x50, 0x4e, 0x47];
const textOf = (svg: string) => svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const centre = latLngToCell(48.139, 11.575, 8);
const summary = (n: number) => ({ n, mean: 0.6, dominant: 4, shares: [0.1, 0.05, 0.2, 0.05, 0.3, 0.1, 0.1, 0.03, 0.04, 0.03] });
const unlocked: Snapshot = {
  schema: 2, city: "munich", version: "20261209T1300Z", generated_at: "2026-12-09T13:00:00Z", k: 10, prior_m: 50, window_days: 28,
  unlock_at: 250, status: "unlocked", needed: 0,
  windows: { all: { label: "all", summary: summary(400), cells: gridDisk(centre, 1).map((id) => ({ id, ...summary(40) })), areas: [], happy_areas: [], happy_places: [] } },
  hourly: null, live: null, today_vs_usual: { today: 66, usual: 63 }, reasons: {},
};

describe("share cards", () => {
  it("renders a labelled seeded card on the preview while a city has no live snapshot", async () => {
    const res = await get("/card/starnberg.png?lang=de");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-card-kind")).toBe("seeded");
    const body = new Uint8Array(await res.arrayBuffer());
    expect([...body.slice(0, 4)]).toEqual(PNG);
    expect(body.length).toBeGreaterThan(5000);
    // cached in R2 per version/format/lang (written in waitUntil)
    let found = false;
    for (let i = 0; i < 50 && !found; i++) {
      found = (await E.SNAPSHOTS.list({ prefix: "cards/starnberg/" })).objects.some((o) => o.key.endsWith("/x-de.png"));
      if (!found) await new Promise((r) => setTimeout(r, 20));
    }
    expect(found).toBe(true);
  });

  it("renders a live card only from the published snapshot (unlocked city), with 304 on ETag", async () => {
    await E.SNAPSHOTS.put(keys.latest("munich"), JSON.stringify(unlocked), { customMetadata: { version: unlocked.version } });
    _resetSnapshotCache();
    const res = await get("/card/munich.png?format=portrait&lang=en");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-card-kind")).toBe("live");
    const etag = res.headers.get("etag")!;
    expect(etag).toContain(unlocked.version);
    await res.arrayBuffer();
    const again = await get("/card/munich.png?format=portrait&lang=en", { headers: { "if-none-match": etag } });
    expect(again.status).toBe(304);
  });

  it("without the seeded fallback (live default) a collecting city gets a numbers-free card over HTTP", async () => {
    const saved = E.CARD_SEEDED_FALLBACK;
    E.CARD_SEEDED_FALLBACK = "false";
    try {
      const res = await get("/card/starnberg.png?lang=en&format=square");
      expect(res.status).toBe(200);
      expect(res.headers.get("x-card-kind")).toBe("collecting");
    } finally {
      E.CARD_SEEDED_FALLBACK = saved;
    }
  });

  it("rejects unknown cities, formats and languages", async () => {
    expect((await get("/card/berlin.png")).status).toBe(404);
    expect((await get("/card/munich.png?format=huge")).status).toBe(400);
    expect((await get("/card/munich.png?lang=fr")).status).toBe(400);
    expect((await get("/card/munich.png", { method: "POST" })).status).toBe(405);
  });

  it("collecting cities without the preview fallback get a numbers-free card", () => {
    const collecting = { ...unlocked, status: "collecting" as const, needed: 120, windows: {}, today_vs_usual: null };
    const d = cardData("munich", "en", collecting, false);
    expect(d.kind).toBe("collecting");
    expect(d.summary).toBeNull();
    expect(d.hexes).toEqual([]);
    const svg = cardSvg(d, "x");
    expect(textOf(svg)).toContain("Munich is collecting moods");
    expect(textOf(svg)).toContain("120 more anonymous shares");
    expect(svg).not.toContain("polygon");
    expect(cardAlt(d)).toContain("collecting");
  });

  it("live card text is localised and carries only snapshot numbers", () => {
    const d = cardData("munich", "de", unlocked, true);
    expect(d.kind).toBe("live");
    const svg = cardSvg(d, "x");
    expect(textOf(svg)).toContain("München fühlt sich überwiegend gelassen");
    expect(textOf(svg)).toContain("Stimmung von 400 Menschen");
    expect(textOf(svg)).toContain("echte Daten");
    expect((svg.match(/<polygon/g) ?? []).length).toBe(7);
  });
});

describe("Open Graph tags on the app shell", () => {
  it("points og:image at the server card for the city and language in the URL", async () => {
    const res = await get("/?city=starnberg&lang=de");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<html lang="de"');
    expect(html).toContain(`<meta property="og:image" content="${ORIGIN}/card/starnberg.png?lang=de">`);
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain("So fühlt sich Starnberg");
  });

  it("falls back to Munich and the browser language", async () => {
    const html = await (await get("/", { headers: { "accept-language": "de-AT,de;q=0.9,en;q=0.5" } })).text();
    expect(html).toContain("/card/munich.png?lang=de");
    const en = await (await get("/?city=nowhere")).text();
    expect(en).toContain("/card/munich.png?lang=en");
  });
});
