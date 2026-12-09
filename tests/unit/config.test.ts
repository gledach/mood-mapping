import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Parse JSONC (comments + trailing commas), respecting strings. */
function jsonc(src: string): any {
  let out = "", i = 0, str = false;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (str) { out += c; if (c === "\\") out += src[++i]; else if (c === '"') str = false; i++; continue; }
    if (c === '"') { str = true; out += c; i++; continue; }
    if (c === "/" && n === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && n === "*") { i += 2; while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++; i += 2; continue; }
    out += c; i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

const raw = readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8");
const cfg = jsonc(raw);

describe("wrangler.jsonc: default config = free-plan demo", () => {
  it("runs only the tiny demo Worker, and only for /tiles/*; everything else is a static asset", () => {
    expect(cfg.main).toBe("worker/demo.ts");
    expect(cfg.assets.run_worker_first).toEqual(["/tiles/*"]);
  });
  it("has no API, database, limiter, snapshot bucket, cron or secrets in the demo", () => {
    expect(cfg.d1_databases).toBeUndefined();
    expect(cfg.durable_objects).toBeUndefined();
    expect(cfg.migrations).toBeUndefined();
    expect(cfg.triggers).toEqual({ crons: [] });
    expect(cfg.vars).toBeUndefined();
    expect(cfg.r2_buckets.map((b: any) => b.binding)).toEqual(["TILES"]);
  });
  it("keeps the live product in env.live", () => {
    const live = cfg.env.live;
    expect(live.main).toBe("worker/index.ts");
    expect(live.d1_databases[0].binding).toBe("DB");
    expect(live.durable_objects.bindings.map((b: any) => b.name).sort()).toEqual(["LIMITER", "SALT"]);
    expect(live.triggers.crons).toEqual(["*/5 * * * *"]);
    expect(live.vars.CARD_SEEDED_FALLBACK).toBe("false");
    expect(live.assets.run_worker_first).toContain("/api/*");
  });
  it("contains no account IDs, database IDs or personal data (open-source ready)", () => {
    expect(raw).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(raw).not.toMatch(/\b[0-9a-f]{32}\b/i);
    expect(raw).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}|workers\.dev/i);
  });
  it("keeps the Turnstile key a public TEST key (no real key in the repo)", () => {
    expect(cfg.env.live.vars.TURNSTILE_SITE_KEY).toMatch(/^[123]x0{20,}/);
  });
});
