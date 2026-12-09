/**
 * Preview Worker: serves the static prototype and the self-hosted Protomaps basemap.
 * /tiles/*.pmtiles is read from an R2 bucket in the EU jurisdiction with HTTP Range support
 * (Workers static assets do not answer Range requests). No logging, no cookies, no third parties.
 */
interface Env {
  ASSETS: Fetcher;
  TILES: R2Bucket;
}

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

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const m = TILE_RE.exec(url.pathname);
    if (!m) return env.ASSETS.fetch(req);
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });

    const range = parseRange(req.headers.get("range"));
    const obj = await env.TILES.get(`${m[1]}.pmtiles`, {
      range,
      onlyIf: req.headers.get("if-match") ? { etagMatches: req.headers.get("if-match")! } : undefined,
    });
    if (!obj) return new Response("Not found", { status: 404 });
    const headers = new Headers({
      "content-type": "application/octet-stream",
      "accept-ranges": "bytes",
      etag: obj.httpEtag,
      "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
    });
    if (!("body" in obj)) return new Response(null, { status: 412, headers }); // etag mismatch: archive changed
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
  },
} satisfies ExportedHandler<Env>;
