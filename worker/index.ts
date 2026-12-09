/**
 * Mood Mapping Worker (preview).
 * - /api/*   submissions: strict validation → Turnstile Siteverify → salted-hash limiter (DO, EU) → D1 counters (EU)
 * - /tiles/* self-hosted Protomaps basemap from EU R2 with Range support
 * - cron     snapshot job: D1 counters → k-anonymous JSON snapshots on EU R2 (visitors only read those)
 * - else     static prototype (Workers static assets)
 * We never log request bodies, IPs or user agents.
 */
import type { Env } from "./env";
import { handleApi } from "./api";
import { isTileRequest, serveTile } from "./tiles";
import { runSnapshots } from "./publish";

export { Limiter, SaltKeeper } from "./limiter";

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(req, env, url);
      } catch {
        return new Response(JSON.stringify({ ok: false, error: "internal" }), { status: 500, headers: { "content-type": "application/json", "cache-control": "no-store" } });
      }
    }
    if (isTileRequest(url)) return serveTile(req, env, url);
    return env.ASSETS.fetch(req);
  },

  /** Cron Trigger: rebuild and publish snapshots (see worker/publish.ts). */
  async scheduled(_ctrl: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runSnapshots(env).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
