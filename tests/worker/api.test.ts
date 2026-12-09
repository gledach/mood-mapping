import { env, exports } from "cloudflare:workers";
import { applyD1Migrations, runInDurableObject } from "cloudflare:test";
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { latLngToCell, cellToParent } from "h3-js";
import type { Env } from "../../worker/env";
import { SITEVERIFY_URL } from "../../worker/turnstile";
import { DAY_MS, type Limiter, type SaltKeeper } from "../../worker/limiter";
import { hourLocal } from "../../worker/counters";

const E = env as unknown as Env & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
const ORIGIN = "https://mood.example";
const SCHWABING = latLngToCell(48.164, 11.585, 8);

let siteverifyCalls = 0;
let siteverifyResult: Record<string, unknown> = { success: true, hostname: "mood.example", action: "submit-mood" };
const realFetch = globalThis.fetch;

beforeAll(async () => {
  await applyD1Migrations(E.DB, E.TEST_MIGRATIONS);
});

beforeEach(() => {
  siteverifyCalls = 0;
  siteverifyResult = { success: true, hostname: "mood.example", action: "submit-mood" };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === SITEVERIFY_URL) {
      siteverifyCalls++;
      const form = init?.body as FormData;
      // remoteip must never be sent
      expect(form.has("remoteip")).toBe(false);
      return Response.json(siteverifyResult);
    }
    return realFetch(input as RequestInfo, init);
  });
});
afterEach(() => vi.restoreAllMocks());

let uaCounter = 0;
function submit(body: unknown, opts: { ua?: string; ip?: string; origin?: string; contentType?: string; raw?: string } = {}) {
  return exports.default.fetch(
    new Request(ORIGIN + "/api/mood", {
      method: "POST",
      headers: {
        origin: opts.origin ?? ORIGIN,
        "content-type": opts.contentType ?? "application/json",
        "user-agent": opts.ua ?? `test-agent-${++uaCounter}`,
        "cf-connecting-ip": opts.ip ?? "203.0.113.7",
      },
      body: opts.raw ?? JSON.stringify(body),
    }),
  );
}
const valid = (extra: Record<string, unknown> = {}) => ({ city: "munich", mood: "calm", turnstile_token: "XXXX.DUMMY.TOKEN.XXXX", ...extra });

async function count(sql: string, ...binds: unknown[]) {
  return (await E.DB.prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? 0;
}

describe("GET /api/config", () => {
  it("returns the public site key and limits, no secrets", async () => {
    const res = await exports.default.fetch(ORIGIN + "/api/config");
    const body = await res.json<Record<string, unknown>>();
    expect(res.status).toBe(200);
    expect(body.turnstile_site_key).toBe("1x00000000000000000000AA");
    expect(JSON.stringify(body)).not.toMatch(/secret/i);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("POST /api/mood: happy path", () => {
  it("adds +1 to aggregate counters only", async () => {
    const res = await submit(valid({ cell: SCHWABING, place_type: "park", reasons: ["nature", "weather"] }));
    expect(res.status).toBe(200);
    const body = await res.json<{ ok: boolean; next_allowed_at: number }>();
    expect(body.ok).toBe(true);
    expect(body.next_allowed_at).toBeGreaterThan(Date.now());
    const hour = hourLocal(Date.now(), "Europe/Berlin");
    expect(await count("SELECT n FROM mood_counts WHERE city_id='munich' AND cell=? AND mood='calm' AND place_type='park' AND hour_local=?", SCHWABING, hour)).toBe(1);
    expect(await count("SELECT SUM(n) AS n FROM reason_counts WHERE city_id='munich' AND mood='calm' AND hour_local=?", hour)).toBe(2);
    expect(siteverifyCalls).toBe(1);
  });

  it("upserts: a second person in the same bucket increments n, no new row", async () => {
    await submit(valid({ mood: "joyful" }), { ua: "person-a" });
    await submit(valid({ mood: "joyful" }), { ua: "person-b" });
    expect(await count("SELECT n FROM mood_counts WHERE city_id='munich' AND cell='' AND mood='joyful'")).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM mood_counts WHERE city_id='munich' AND cell='' AND mood='joyful'")).toBe(1);
  });

  it("stores no person-level data anywhere in D1", async () => {
    await submit(valid({ mood: "content" }), { ua: "Mozilla/5.0 unique-UA-xyz", ip: "198.51.100.42" });
    const tables = (await E.DB.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'").all<{ name: string; sql: string }>()).results;
    expect(tables.map((t) => t.name).sort()).toEqual(["cities", "mood_counts", "quarantine_stats", "reason_counts", "snapshots"]);
    for (const t of tables.filter((t) => t.name !== "cities")) expect(t.sql).not.toMatch(/\b(ip|user_agent|hash|lat|lng|latitude|longitude|created_at|token)\b/i);
    for (const t of ["mood_counts", "reason_counts"]) {
      const dump = JSON.stringify((await E.DB.prepare(`SELECT * FROM ${t}`).all()).results);
      expect(dump).not.toContain("198.51.100.42");
      expect(dump).not.toContain("unique-UA-xyz");
      expect(dump).not.toContain("DUMMY");
    }
  });
});

describe("POST /api/mood: strict validation", () => {
  const cases: [string, unknown, string][] = [
    ["unknown field (free text)", valid({ comment: "hello" }), "unknown_field"],
    ["coordinates", valid({ lat: 48.1, lng: 11.5 }), "unknown_field"],
    ["unknown city", valid({ city: "berlin" }), "invalid_city"],
    ["free-text mood", valid({ mood: "meh" }), "invalid_mood"],
    ["cell not H3", valid({ cell: "not-a-cell" }), "invalid_cell"],
    ["res-7 cell", valid({ cell: cellToParent(SCHWABING, 7) }), "invalid_cell_resolution"],
    ["res-9 cell", valid({ cell: latLngToCell(48.164, 11.585, 9) }), "invalid_cell_resolution"],
    ["cell outside city", valid({ cell: latLngToCell(52.52, 13.405, 8) }), "cell_outside_city"],
    ["bad place type", valid({ place_type: "Café Luitpold" }), "invalid_place_type"],
    ["three reasons", valid({ reasons: ["weather", "food", "music"] }), "invalid_reasons"],
    ["health reason", valid({ reasons: ["health"] }), "invalid_reasons"],
    ["duplicate reasons", valid({ reasons: ["food", "food"] }), "duplicate_reasons"],
    ["missing token", { city: "munich", mood: "calm" }, "missing_turnstile_token"],
    ["array body", [1, 2], "body_not_object"],
  ];
  for (const [name, body, code] of cases) {
    it(`rejects ${name}`, async () => {
      const res = await submit(body);
      expect(res.status).toBe(400);
      expect((await res.json<{ error: string }>()).error).toBe(code);
    });
  }
  it("rejects non-JSON, oversized, cross-origin and wrong methods", async () => {
    expect((await submit(null, { raw: "city=munich", contentType: "application/x-www-form-urlencoded" })).status).toBe(415);
    expect((await submit(null, { raw: "{" })).status).toBe(400);
    expect((await submit(valid({ turnstile_token: "x".repeat(1100) }))).status).toBe(413);
    expect((await submit(valid(), { origin: "https://evil.example" })).status).toBe(403);
    expect((await exports.default.fetch(ORIGIN + "/api/mood")).status).toBe(405);
    expect(siteverifyCalls).toBe(0); // validation happens before any outbound call
  });
});

describe("Turnstile", () => {
  it("rejects failed Siteverify and writes nothing", async () => {
    siteverifyResult = { success: false, "error-codes": ["invalid-input-response"] };
    const before = await count("SELECT COALESCE(SUM(n),0) AS n FROM mood_counts");
    const res = await submit(valid({ mood: "low" }));
    expect(res.status).toBe(403);
    expect((await res.json<{ error: string }>()).error).toBe("turnstile_failed");
    expect(await count("SELECT COALESCE(SUM(n),0) AS n FROM mood_counts")).toBe(before);
  });
});

describe("rate limiter", () => {
  it("enforces the per-city cooldown and reports next_allowed_at; status peeks without counting", async () => {
    const ua = "cooldown-ua";
    expect((await submit(valid(), { ua })).status).toBe(200);
    const again = await submit(valid({ mood: "tired" }), { ua });
    expect(again.status).toBe(429);
    const body = await again.json<{ reason: string; next_allowed_at: number }>();
    expect(body.reason).toBe("cooldown");
    expect(Number(again.headers.get("retry-after"))).toBeGreaterThan(170 * 60);
    // another city is a separate scope
    expect((await submit(valid({ city: "starnberg" }), { ua })).status).toBe(200);
    // status endpoint
    const st = await exports.default.fetch(new Request(ORIGIN + "/api/status?city=munich", { headers: { "user-agent": ua, "cf-connecting-ip": "203.0.113.7" } }));
    const sb = await st.json<{ allowed: boolean; next_allowed_at: number }>();
    expect(sb.allowed).toBe(false);
    expect(sb.next_allowed_at).toBe(body.next_allowed_at);
  });

  it("applies the daily cap and the one-vote-per-hex influence cap (direct DO calls with a fake clock)", async () => {
    const stub = E.LIMITER.get(E.LIMITER.idFromName("test-shard-cap"));
    const t0 = Date.parse("2026-12-09T08:00:00Z");
    const base = { key: "k1", cellKey: null, commit: true, cooldownMs: 60_000, dailyCap: 2 };
    expect((await stub.check({ ...base, city: "munich", now: t0 })).allowed).toBe(true);
    expect((await stub.check({ ...base, city: "munich", now: t0 + 120_000 })).allowed).toBe(true);
    const capped = await stub.check({ ...base, city: "munich", now: t0 + 240_000 });
    expect(capped).toMatchObject({ allowed: false, reason: "daily_cap" });
    const hexBase = { key: "k2", city: "munich", cellKey: "hexA", commit: true, cooldownMs: 60_000, dailyCap: 5 };
    expect((await stub.check({ ...hexBase, now: t0 })).allowed).toBe(true);
    expect(await stub.check({ ...hexBase, now: t0 + 120_000 })).toMatchObject({ allowed: false, reason: "hex_cap" });
    expect((await stub.check({ ...hexBase, cellKey: "hexB", now: t0 + 240_000 })).allowed).toBe(true);
  });

  it("deletes every record within 24 hours", async () => {
    const stub = E.LIMITER.get(E.LIMITER.idFromName("test-shard-expiry"));
    const t0 = Date.parse("2026-12-09T08:00:00Z");
    await stub.check({ key: "k", city: "munich", cellKey: "hexX", now: t0, commit: true, cooldownMs: 60_000, dailyCap: 5 });
    await stub.check({ key: "k", city: "munich", cellKey: "hexY", now: t0 + 3_600_000, commit: true, cooldownMs: 60_000, dailyCap: 5 });
    expect(await stub.purgeAt(t0 + DAY_MS - 1)).toBeGreaterThan(0);
    expect(await stub.purgeAt(t0 + DAY_MS)).toBeGreaterThan(0); // rows created an hour later still live
    expect(await stub.purgeAt(t0 + 3_600_000 + DAY_MS)).toBe(0);
    // the alarm is scheduled so this also happens without traffic
    await runInDurableObject(stub, async (_inst: Limiter, state) => {
      expect(await state.storage.getAlarm()).not.toBeNull();
    });
  });

  it("stores no IP, user agent or cell id in the limiter", async () => {
    const ua = "limiter-privacy-UA";
    await submit(valid({ cell: SCHWABING, mood: "okay" }), { ua, ip: "192.0.2.99" });
    // look through all 16 shards
    for (let s = 0; s < 16; s++) {
      const stub = E.LIMITER.get(E.LIMITER.idFromName("shard-" + s));
      await runInDurableObject(stub, async (_i: Limiter, state) => {
        const rows = state.storage.sql.exec("SELECT * FROM limits").toArray();
        const dump = JSON.stringify(rows);
        expect(dump).not.toContain("192.0.2.99");
        expect(dump).not.toContain(ua);
        expect(dump).not.toContain(SCHWABING);
      });
    }
  });
});

describe("daily salt", () => {
  it("keeps exactly one salt and rotates it when the day changes", async () => {
    const stub = E.SALT.get(E.SALT.idFromName("test-salt"));
    const a = await stub.getSalt("2026-12-09");
    expect(await stub.getSalt("2026-12-09")).toBe(a);
    const b = await stub.getSalt("2026-12-10");
    expect(b).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await stub.count()).toBe(1);
    await runInDurableObject(stub, async (_i: SaltKeeper, state) => {
      expect(await state.storage.getAlarm()).toBe(Date.parse("2026-12-11T00:00:00Z"));
    });
  });
});
