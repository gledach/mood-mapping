import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

/**
 * Abuse limiter (concept: "Rate limit" + "Influence cap").
 *
 * - SaltKeeper holds one random salt per UTC day. When the day changes the old salt is overwritten, and an alarm
 *   deletes it at the day boundary even without traffic. Without the salt, yesterday's hashes can't be recomputed.
 * - The Worker computes key = HMAC-SHA256(daily salt, IP + "\n" + user agent). IP and user agent never reach storage.
 * - Limiter (16 shards by key prefix, EU jurisdiction) stores only: key, a scope, a counter, timestamps.
 *   Every row expires 24 h after it was created and is deleted lazily on access and by an alarm.
 * - The hex scope uses HMAC(key, cell), so the limiter never stores a cell id either.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
export const SHARDS = 16;

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}

export class SaltKeeper extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS salt (id INTEGER PRIMARY KEY CHECK (id = 1), day TEXT NOT NULL, value TEXT NOT NULL)");
    });
  }

  /** Returns today's salt, creating (and replacing yesterday's) if needed. */
  async getSalt(day: string): Promise<string> {
    const row = this.ctx.storage.sql.exec<{ day: string; value: string }>("SELECT day, value FROM salt WHERE id = 1").toArray()[0];
    if (row && row.day === day) return row.value;
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const value = toHex(bytes.buffer);
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO salt (id, day, value) VALUES (1, ?, ?)", day, value);
    // delete at the next UTC midnight even if nobody asks again
    const next = Date.parse(day + "T00:00:00Z") + DAY_MS;
    await this.ctx.storage.setAlarm(next);
    return value;
  }

  /** Test/inspection helper: how many salts exist (always 0 or 1). */
  async count(): Promise<number> {
    return this.ctx.storage.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM salt").one().c;
  }

  async alarm(): Promise<void> {
    const today = utcDay(Date.now());
    this.ctx.storage.sql.exec("DELETE FROM salt WHERE day <> ?", today);
  }
}

export interface LimitRequest {
  key: string; // salted hash of IP + UA
  city: string;
  cellKey: string | null; // HMAC(key, cell) or null for city-only shares
  now: number;
  commit: boolean; // false = only peek (used by GET /api/status)
  cooldownMs: number;
  dailyCap: number;
}

export interface LimitResult {
  allowed: boolean;
  reason?: "cooldown" | "daily_cap" | "hex_cap";
  nextAllowedAt: number | null;
}

export class Limiter extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS limits (
        key TEXT NOT NULL, scope TEXT NOT NULL, count INTEGER NOT NULL, last_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        PRIMARY KEY (key, scope))`);
      this.ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS limits_expiry ON limits (expires_at)");
    });
  }

  private row(key: string, scope: string) {
    return this.ctx.storage.sql
      .exec<{ count: number; last_at: number; expires_at: number }>("SELECT count, last_at, expires_at FROM limits WHERE key = ? AND scope = ?", key, scope)
      .toArray()[0];
  }

  async check(r: LimitRequest): Promise<LimitResult> {
    this.purge(r.now);
    const city = this.row(r.key, "city:" + r.city);
    const day = this.row(r.key, "day");
    const hex = r.cellKey ? this.row(r.key, "hex:" + r.cellKey) : undefined;

    let result: LimitResult = { allowed: true, nextAllowedAt: null };
    if (city && city.last_at + r.cooldownMs > r.now) result = { allowed: false, reason: "cooldown", nextAllowedAt: city.last_at + r.cooldownMs };
    else if (day && day.count >= r.dailyCap) result = { allowed: false, reason: "daily_cap", nextAllowedAt: day.expires_at };
    else if (hex) result = { allowed: false, reason: "hex_cap", nextAllowedAt: hex.expires_at };

    if (result.allowed && r.commit) {
      const exp = r.now + DAY_MS;
      const up = `INSERT INTO limits (key, scope, count, last_at, expires_at) VALUES (?, ?, 1, ?, ?)
                  ON CONFLICT (key, scope) DO UPDATE SET count = count + 1, last_at = excluded.last_at`;
      this.ctx.storage.sql.exec(up, r.key, "city:" + r.city, r.now, exp);
      this.ctx.storage.sql.exec(up, r.key, "day", r.now, exp);
      if (r.cellKey) this.ctx.storage.sql.exec(up, r.key, "hex:" + r.cellKey, r.now, exp);
      if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(exp);
      result.nextAllowedAt = r.now + r.cooldownMs;
    }
    return result;
  }

  /** Delete every row whose 24 h lifetime is over. Returns the number of rows left. */
  purge(now: number): number {
    this.ctx.storage.sql.exec("DELETE FROM limits WHERE expires_at <= ?", now);
    return this.ctx.storage.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM limits").one().c;
  }

  async purgeAt(now: number): Promise<number> {
    return this.purge(now);
  }

  async alarm(): Promise<void> {
    this.purge(Date.now());
    const next = this.ctx.storage.sql.exec<{ m: number | null }>("SELECT MIN(expires_at) AS m FROM limits").one().m;
    if (next !== null) await this.ctx.storage.setAlarm(next);
  }
}

/**
 * Durable Objects are addressed in the EU jurisdiction. Local workerd (tests, wrangler dev) does not implement
 * jurisdictions, so tests set DO_JURISDICTION to "none"; deployed config always uses "eu".
 */
export function inJurisdiction<T extends Rpc.DurableObjectBranded | undefined>(env: Env, ns: DurableObjectNamespace<T>): DurableObjectNamespace<T> {
  return env.DO_JURISDICTION === "none" ? ns : ns.jurisdiction("eu");
}

let saltCache: { day: string; value: string } | null = null;
export function _resetSaltCache() { saltCache = null; }

/** Compute the salted key for this request and return the Limiter shard stub (EU jurisdiction). */
export async function limiterFor(env: Env, req: Request, now: number) {
  const day = utcDay(now);
  if (!saltCache || saltCache.day !== day) {
    const keeper = env.SALT.get(inJurisdiction(env, env.SALT).idFromName("salt"));
    saltCache = { day, value: await keeper.getSalt(day) };
  }
  const ip = req.headers.get("cf-connecting-ip") ?? "0.0.0.0";
  const ua = req.headers.get("user-agent") ?? "";
  const key = await hmacHex(saltCache.value, ip + "\n" + ua);
  const shard = parseInt(key.slice(0, 2), 16) % SHARDS;
  const ns = inJurisdiction(env, env.LIMITER);
  const stub = ns.get(ns.idFromName("shard-" + shard));
  return { key, stub };
}
