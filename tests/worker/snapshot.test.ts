import { env, exports } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import worker from "../../worker/index";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { SITEVERIFY_URL } from "../../worker/turnstile";
import { latLngToCell, gridDisk } from "h3-js";
import type { Env } from "../../worker/env";
import { runSnapshots, keys, versionTime, MIN_DELAY_MS } from "../../worker/publish";
import { serveSnapshot, _resetSnapshotCache } from "../../worker/snapshot-serve";
import { hourLocal } from "../../worker/time";
import type { Snapshot } from "../../src/snapshot-types";

const E = env as unknown as Env & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
const ORIGIN = "https://mood.example";
const NOW = Date.parse("2026-12-09T13:20:00Z");

beforeAll(async () => {
  await applyD1Migrations(E.DB, E.TEST_MIGRATIONS);
  // synthetic counters for Munich only (Starnberg stays empty → "collecting")
  const centre = latLngToCell(48.139, 11.575, 8);
  const stmts = [];
  for (let day = 1; day <= 14; day++)
    for (const h of [8, 12, 18]) {
      const hour = hourLocal(NOW - day * 86_400_000 + (h - 14) * 3_600_000, "Europe/Berlin");
      for (const c of gridDisk(centre, 1)) {
        stmts.push(E.DB.prepare("INSERT INTO mood_counts (city_id, cell, hour_local, mood, place_type, risk, n) VALUES ('munich', ?, ?, 'calm', 'park', 0, 3)").bind(c, hour));
        stmts.push(E.DB.prepare("INSERT INTO mood_counts (city_id, cell, hour_local, mood, place_type, risk, n) VALUES ('munich', ?, ?, 'tired', '', 1, 1)").bind(c, hour));
      }
      stmts.push(E.DB.prepare("INSERT INTO reason_counts (city_id, hour_local, mood, reason, n) VALUES ('munich', ?, 'calm', 'nature', 4)").bind(hour));
    }
  await E.DB.batch(stmts);
});

const get = (path: string, init?: RequestInit) => exports.default.fetch(new Request(ORIGIN + path, init));

describe("snapshot job and serving", () => {
  it("returns 404 before anything is published", async () => {
    _resetSnapshotCache();
    const res = await get("/api/snapshot/munich");
    expect(res.status).toBe(404);
    expect((await res.json<{ error: string }>()).error).toBe("no_snapshot_yet");
  });

  it("builds pending first, then promotes it to latest after the delay", async () => {
    const first = await runSnapshots(E, NOW);
    expect(first.find((r) => r.city === "munich")).toMatchObject({ promoted: null, status: "unlocked" });
    expect(first.find((r) => r.city === "starnberg")).toMatchObject({ status: "collecting" });
    expect(await E.SNAPSHOTS.get(keys.latest("munich"))).toBeNull();

    // a run too soon doesn't promote
    const tooSoon = await runSnapshots(E, NOW + 60_000);
    expect(tooSoon[0].promoted).toBeNull();

    const later = await runSnapshots(E, NOW + MIN_DELAY_MS + 60_000);
    const m = later.find((r) => r.city === "munich")!;
    expect(m.promoted).not.toBeNull();
    // published data is at least ~5 minutes old
    expect(NOW + MIN_DELAY_MS + 60_000 - versionTime(m.promoted!)).toBeGreaterThanOrEqual(MIN_DELAY_MS - 60_000);
    const row = await E.DB.prepare("SELECT r2_key FROM snapshots WHERE city_id='munich' AND window='latest'").first<{ r2_key: string }>();
    expect(row!.r2_key).toBe(keys.version("munich", m.promoted!));
  });

  it("serves the latest snapshot with cache headers and ETag", async () => {
    _resetSnapshotCache();
    const res = await get("/api/snapshot/munich");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age=60");
    const s = await res.json<Snapshot>();
    expect(s.schema).toBe(1);
    expect(s.status).toBe("unlocked");
    expect(s.windows.all!.cells.length).toBeGreaterThan(0);
    for (const c of s.windows.all!.cells) expect(c.n).toBeGreaterThanOrEqual(10);
    expect(s.reasons.calm?.[0].reason).toBe("nature");
    const etag = res.headers.get("etag")!;
    const again = await get("/api/snapshot/munich", { headers: { "if-none-match": etag } });
    expect(again.status).toBe(304);
    // versioned URL is immutable
    const v = await get(`/api/snapshot/munich/${s.version}`);
    expect(v.status).toBe(200);
    expect(v.headers.get("cache-control")).toContain("immutable");
    expect((await get("/api/snapshot/munich/../../etc")).status).toBeGreaterThanOrEqual(400);
    expect((await get("/api/snapshot/berlin")).status).toBe(404);
  });

  it("collecting cities publish only progress", async () => {
    const s = await (await get("/api/snapshot/starnberg")).json<Snapshot>();
    expect(s.status).toBe("collecting");
    expect(s.needed).toBe(250);
    expect(s.windows).toEqual({});
  });

  it("visitors never read D1", async () => {
    _resetSnapshotCache();
    const noDb = new Proxy({}, { get() { throw new Error("D1 must not be touched when serving snapshots"); } });
    const res = await serveSnapshot(new Request(ORIGIN + "/api/snapshot/munich"), { ...E, DB: noDb as D1Database }, new URL(ORIGIN + "/api/snapshot/munich"));
    expect(res.status).toBe(200);
  });

  it("deletes versioned snapshots older than 48 hours", async () => {
    await runSnapshots(E, NOW + 50 * 3_600_000);
    const listed = await E.SNAPSHOTS.list({ prefix: "snapshots/munich/v/" });
    for (const o of listed.objects) expect(versionTime(o.key.split("/").pop()!.replace(".json", ""))).toBeGreaterThan(NOW + 2 * 3_600_000 - 1);
  });

  it("the scheduled handler runs the job", async () => {
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "*/5 * * * *", scheduledTime: Date.now() }), E, ctx);
    await waitOnExecutionContext(ctx);
    expect(await E.SNAPSHOTS.get(keys.pending("munich"))).not.toBeNull();
  });
});

describe("plausibility at submission", () => {
  it("stores a mismatching country as a risk flag on the counter, without rejecting", async () => {
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input instanceof Request ? input.url : input) === SITEVERIFY_URL ? Response.json({ success: true }) : real(input as RequestInfo, init));
    const res = await exports.default.fetch(
      new Request(ORIGIN + "/api/mood", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "plausibility-ua", "cf-connecting-ip": "203.0.113.9" },
        body: JSON.stringify({ city: "starnberg", mood: "energised", turnstile_token: "XXXX.DUMMY.TOKEN.XXXX" }),
        cf: { country: "US", latitude: "40.7", longitude: "-74.0" },
      } as RequestInit),
    );
    expect(res.status).toBe(200);
    const r = await E.DB.prepare("SELECT risk, n FROM mood_counts WHERE city_id='starnberg' AND mood='energised'").first<{ risk: number; n: number }>();
    expect(r).toEqual({ risk: 1, n: 1 });
    vi.restoreAllMocks();
  });
});
