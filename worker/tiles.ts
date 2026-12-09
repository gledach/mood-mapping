import { parseFrameAncestors, tileRequestAllowed } from "../shared/frame-ancestors";

/** The only binding the tile route needs (so the demo Worker does not depend on D1, DOs or snapshots). */

export interface TileEnv {
  TILES: R2Bucket;
  /** Origins allowed to hotlink the tiles (same list as the embed frame-ancestors). Default: shared/frame-ancestors.ts. */
  EMBED_FRAME_ANCESTORS?: string;
  /** "false": also reject requests without any Origin/Referer/Sec-Fetch-Site (curl, scripts). Default: allow. */
  TILE_ALLOW_NO_ORIGIN?: string;
}

/** Serve the self-hosted PMTiles basemap from EU R2 with HTTP Range (static assets don't support Range). */
const TILE_RE = /^\/tiles\/(world|region)\.pmtiles$/;

function parseRange(h: string | null): R2Range | undefined {
  if (!h) return undefined;
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m) return undefined;
  const [, a, b] = m;
  if (a === "" && b !== "") return { suffix: Number(b) };
  if (b === "") return { offset: Number(a) };
  return { offset: Number(a), length: Number(b) - Number(a) + 1 };
}

export function isTileRequest(url: URL) {
  return TILE_RE.test(url.pathname);
}

export async function serveTile(req: Request, env: TileEnv, url: URL): Promise<Response> {
  if (!tileRequestAllowed(req, url, parseFrameAncestors(env.EMBED_FRAME_ANCESTORS), env.TILE_ALLOW_NO_ORIGIN !== "false"))
    return new Response("Hotlinking the basemap is not allowed", { status: 403, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  const m = TILE_RE.exec(url.pathname)!;
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
  const range = parseRange(req.headers.get("range"));
  const ifMatch = req.headers.get("if-match");
  const obj = await env.TILES.get(`${m[1]}.pmtiles`, { range, onlyIf: ifMatch ? { etagMatches: ifMatch } : undefined });
  if (!obj) return new Response("Not found", { status: 404 });
  const headers = new Headers({
    "content-type": "application/octet-stream",
    "accept-ranges": "bytes",
    etag: obj.httpEtag,
    "cache-control": "public, max-age=86400",
    "vary": "origin, sec-fetch-site",
    "x-content-type-options": "nosniff",
  });
  if (!("body" in obj)) return new Response(null, { status: 412, headers });
  if (range && obj.range) {
    const r = obj.range as { offset?: number; length?: number; suffix?: number };
    const offset = r.suffix !== undefined ? obj.size - r.suffix : (r.offset ?? 0);
    const length = r.suffix !== undefined ? r.suffix : (r.length ?? obj.size - offset);
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    headers.set("content-length", String(length));
    return new Response(req.method === "HEAD" ? null : obj.body, { status: 206, headers });
  }
  headers.set("content-length", String(obj.size));
  return new Response(req.method === "HEAD" ? null : obj.body, { status: 200, headers });
}
