import type { Limiter, SaltKeeper } from "./limiter";

export interface Env {
  ASSETS: Fetcher;
  TILES: R2Bucket;
  DB: D1Database;
  LIMITER: DurableObjectNamespace<Limiter>;
  SALT: DurableObjectNamespace<SaltKeeper>;
  /** Public site key. Preview uses Cloudflare's always-pass test key. TODO(Alek): set the real one in wrangler.jsonc vars. */
  TURNSTILE_SITE_KEY: string;
  /** Secret key. TODO(Alek): add the real one via `wrangler secret put TURNSTILE_SECRET_KEY` (secure field, never in chat). */
  TURNSTILE_SECRET_KEY?: string;
  /** "true" only on preview: falls back to Cloudflare's always-pass test secret when no real secret is set. */
  TURNSTILE_TEST_MODE?: string;
  /** "eu" in every deployed config; "none" only in local tests (workerd has no jurisdictions). */
  DO_JURISDICTION?: string;
  COOLDOWN_MINUTES?: string;
  DAILY_CAP?: string;
}
