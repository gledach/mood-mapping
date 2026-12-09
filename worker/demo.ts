/**
 * Mood Mapping DEMO Worker: the only code that runs in the default (free-plan) deployment.
 *
 * wrangler.jsonc sets assets.run_worker_first = ["/tiles/*"], so every other request (pages, scripts, share cards,
 * embeds) is answered by Cloudflare's static asset layer without invoking this Worker. What is left is the PMTiles
 * basemap, which needs HTTP Range reads from R2 (static assets don't do Range).
 *
 * Keep this file tiny: no imports besides tiles.ts, no parsing, no crypto, no JSON. It must stay far below 10 ms CPU.
 * The full product Worker (API, limiter, snapshots, cards) is worker/index.ts, used by `--env live`.
 */
import { isTileRequest, serveTile, type TileEnv } from "./tiles";

export default {
  async fetch(req: Request, env: TileEnv & { ASSETS?: Fetcher }): Promise<Response> {
    const url = new URL(req.url);
    if (isTileRequest(url)) return serveTile(req, env, url);
    // not reachable with run_worker_first ["/tiles/*"], but never leave a request hanging
    return env.ASSETS ? env.ASSETS.fetch(req) : new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<TileEnv & { ASSETS?: Fetcher }>;
