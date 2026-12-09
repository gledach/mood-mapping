import { CITIES } from "../src/config";
import type { Env } from "./env";
import { validateSubmission } from "./validate";
import { verifyTurnstile } from "./turnstile";
import { hmacHex, limiterFor } from "./limiter";
import { addToCounters } from "./counters";
import { riskFor } from "./plausibility";
import { serveSnapshot } from "./snapshot-serve";

const MAX_BODY = 1024;

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra },
  });
}
const err = (status: number, error: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  json(status, { ok: false, error, ...extra }, headers);

function limits(env: Env) {
  return {
    cooldownMs: Math.max(1, Number(env.COOLDOWN_MINUTES ?? 180)) * 60_000,
    dailyCap: Math.max(1, Number(env.DAILY_CAP ?? 6)),
  };
}

/** Same-origin only: the API has no CORS and refuses cross-site POSTs. */
function sameOrigin(req: Request, url: URL): boolean {
  const origin = req.headers.get("origin");
  return origin === url.origin;
}

export async function handleApi(req: Request, env: Env, url: URL, now = Date.now()): Promise<Response> {
  const path = url.pathname;

  if (path === "/api/config") {
    if (req.method !== "GET") return err(405, "method_not_allowed", {}, { allow: "GET" });
    const { cooldownMs, dailyCap } = limits(env);
    return json(200, { ok: true, turnstile_site_key: env.TURNSTILE_SITE_KEY, cooldown_minutes: cooldownMs / 60_000, daily_cap: dailyCap, cities: CITIES.map((c) => c.id) });
  }

  if (path === "/api/status") {
    if (req.method !== "GET") return err(405, "method_not_allowed", {}, { allow: "GET" });
    const city = url.searchParams.get("city") ?? "";
    if (!CITIES.some((c) => c.id === city)) return err(400, "invalid_city");
    const { key, stub } = await limiterFor(env, req, now);
    const r = await stub.check({ key, city, cellKey: null, now, commit: false, ...limits(env) });
    return json(200, { ok: true, allowed: r.allowed, reason: r.reason ?? null, next_allowed_at: r.allowed ? null : r.nextAllowedAt });
  }

  if (path === "/api/mood") {
    if (req.method !== "POST") return err(405, "method_not_allowed", {}, { allow: "POST" });
    if (!sameOrigin(req, url)) return err(403, "cross_origin");
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return err(415, "json_only");
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return err(413, "too_large");
    const text = await req.text();
    if (text.length > MAX_BODY) return err(413, "too_large");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return err(400, "invalid_json");
    }
    const v = validateSubmission(body);
    if (!v.ok) return err(400, v.error);
    const s = v.value;

    const ts = await verifyTurnstile(env, s.turnstile_token, url.hostname);
    if (!ts.ok) return err(403, "turnstile_failed", { codes: ts.codes });

    const { key, stub } = await limiterFor(env, req, now);
    const cellKey = s.cell ? (await hmacHex(key, s.cell)).slice(0, 32) : null;
    const lim = await stub.check({ key, city: s.city, cellKey, now, commit: true, ...limits(env) });
    if (!lim.allowed) {
      const retry = Math.max(1, Math.ceil(((lim.nextAllowedAt ?? now) - now) / 1000));
      return err(429, "rate_limited", { reason: lim.reason, next_allowed_at: lim.nextAllowedAt }, { "retry-after": String(retry) });
    }

    const risk = riskFor(CITIES.find((c) => c.id === s.city)!, req.cf as Record<string, unknown> | undefined);
    await addToCounters(env.DB, s, now, risk);
    return json(200, { ok: true, next_allowed_at: lim.nextAllowedAt, published_after: "next snapshot (5–15 min)" });
  }

  if (path.startsWith("/api/snapshot/")) {
    if (req.method !== "GET" && req.method !== "HEAD") return err(405, "method_not_allowed", {}, { allow: "GET" });
    return serveSnapshot(req, env, url);
  }

  return err(404, "not_found");
}
