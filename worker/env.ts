import type { Limiter, SaltKeeper } from "./limiter";

export interface Env {
  ASSETS: Fetcher;
  TILES: R2Bucket;
  DB: D1Database;
  /** Published snapshots (EU jurisdiction). Visitors read these, never D1. */
  SNAPSHOTS: R2Bucket;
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
  /** k-anonymity threshold (default 10). */
  K_ANON?: string;
  /** Shares in 28 days before a city's live map opens (decision for Alek; default 250). */
  CITY_UNLOCK?: string;
  /** "true" on the preview only: share cards/embeds for cities below the threshold show labelled seeded data. */
  CARD_SEEDED_FALLBACK?: string;
  DAILY_CAP?: string;
  /** Live mode: origins allowed to frame the embed (and hotlink tiles). See shared/frame-ancestors.ts. */
  EMBED_FRAME_ANCESTORS?: string;
}
