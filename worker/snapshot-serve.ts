import { CITIES } from "../src/config";
import type { Env } from "./env";
import { keys } from "./publish";
import type { Snapshot } from "../src/snapshot-types";

/**
 * GET /api/snapshot/:city            latest published snapshot (short cache)
 * GET /api/snapshot/:city/:version   a specific version (immutable)
 * Served from R2 through a small in-isolate cache and the edge Cache API. Never touches D1.
 */
const mem = new Map<string, { at: number; body: string; version: string }>();
const MEM_TTL = 30_000;

function headers(version: string, cache: string): Headers {
  return new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": cache,
    etag: `"${version}"`,
    "x-snapshot-version": version,
    "x-content-type-options": "nosniff",
  });
}

export function _resetSnapshotCache() { mem.clear(); }

/** Latest published snapshot for a city (R2 via the same 30 s in-isolate cache), or null. */
export async function latestSnapshot(env: Env, city: string): Promise<Snapshot | null> {
  const now = Date.now();
  let m = mem.get(city);
  if (!m || now - m.at > MEM_TTL) {
    const obj = await env.SNAPSHOTS.get(keys.latest(city));
    if (!obj) return null;
    m = { at: now, body: await obj.text(), version: obj.customMetadata?.version ?? "unknown" };
    mem.set(city, m);
  }
  try { return JSON.parse(m.body) as Snapshot; } catch { return null; }
}

export async function serveSnapshot(req: Request, env: Env, url: URL): Promise<Response> {
  const [, , , city, version] = url.pathname.split("/");
  if (!CITIES.some((c) => c.id === city)) return Response.json({ ok: false, error: "invalid_city" }, { status: 404 });

  if (version) {
    if (!/^\d{8}T\d{4}Z$/.test(version)) return Response.json({ ok: false, error: "invalid_version" }, { status: 400 });
    const obj = await env.SNAPSHOTS.get(keys.version(city, version));
    if (!obj) return Response.json({ ok: false, error: "not_found" }, { status: 404, headers: { "cache-control": "public, max-age=60" } });
    return new Response(req.method === "HEAD" ? null : obj.body, { headers: headers(version, "public, max-age=31536000, immutable") });
  }

  const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  const cacheKey = new Request(url.origin + url.pathname, { method: "GET" });
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return conditional(req, hit);
  }
  const now = Date.now();
  let m = mem.get(city);
  if (!m || now - m.at > MEM_TTL) {
    const obj = await env.SNAPSHOTS.get(keys.latest(city));
    if (!obj) return Response.json({ ok: false, error: "no_snapshot_yet" }, { status: 404, headers: { "cache-control": "public, max-age=30" } });
    m = { at: now, body: await obj.text(), version: obj.customMetadata?.version ?? "unknown" };
    mem.set(city, m);
  }
  const res = new Response(m.body, { headers: headers(m.version, "public, max-age=60, stale-while-revalidate=300") });
  if (cache) await cache.put(cacheKey, res.clone());
  return conditional(req, res);
}

function conditional(req: Request, res: Response): Response {
  const inm = req.headers.get("if-none-match");
  if (inm && inm === res.headers.get("etag")) return new Response(null, { status: 304, headers: res.headers });
  return req.method === "HEAD" ? new Response(null, { headers: res.headers }) : res;
}
