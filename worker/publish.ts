import { CITIES, DEFAULT_K } from "../src/config";
import type { Snapshot } from "../src/snapshot-types";
import type { Env } from "./env";
import { buildSnapshot, WINDOW_DAYS, type ReasonRow } from "./snapshot";
import type { CounterRow } from "./quarantine";
import { patternRange } from "./time";

/**
 * Snapshot job (Cron Trigger). Reads D1 counters, builds the public snapshot per city and publishes it to R2 (EU).
 *
 * Publishing delay: each run builds a new snapshot as "pending" and promotes the previous pending one to
 * "latest". With a 5-minute cron, what visitors see is 5–10 minutes old, so no one can watch a single tap
 * change a hex (concept: 5–15 min).
 */
export const MIN_DELAY_MS = 5 * 60_000;
export const RETAIN_MS = 48 * 3_600_000;

export const keys = {
  version: (city: string, v: string) => `snapshots/${city}/v/${v}.json`,
  pending: (city: string) => `snapshots/${city}/pending.json`,
  latest: (city: string) => `snapshots/${city}/latest.json`,
};

export function versionTime(v: string): number {
  // 20261209T1330Z
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})Z$/.exec(v);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : 0;
}

export async function runSnapshots(env: Env, now = Date.now()): Promise<{ city: string; promoted: string | null; built: string; held: number; status: string }[]> {
  const k = Math.max(2, Number(env.K_ANON ?? DEFAULT_K));
  const unlockAt = Math.max(k, Number(env.CITY_UNLOCK ?? 250));
  const out = [];
  for (const city of CITIES) {
    // 1. promote the previous pending snapshot if it is old enough
    let promoted: string | null = null;
    const pending = await env.SNAPSHOTS.get(keys.pending(city.id));
    if (pending) {
      const { version } = (await pending.json()) as { version: string };
      if (now - versionTime(version) >= MIN_DELAY_MS - 30_000) {
        const body = await env.SNAPSHOTS.get(keys.version(city.id, version));
        if (body) {
          await env.SNAPSHOTS.put(keys.latest(city.id), await body.arrayBuffer(), { httpMetadata: { contentType: "application/json" }, customMetadata: { version } });
          await env.DB.prepare(
            `INSERT INTO snapshots (city_id, window, r2_key, generated_at) VALUES (?1, 'latest', ?2, ?3)
             ON CONFLICT (city_id, window) DO UPDATE SET r2_key = excluded.r2_key, generated_at = excluded.generated_at`,
          ).bind(city.id, keys.version(city.id, version), new Date(versionTime(version)).toISOString()).run();
          promoted = version;
        }
      }
    }

    // 2. build a new snapshot from the counters (visitors never read D1; only this job does)
    const { cutoff } = patternRange(now, city.tz, WINDOW_DAYS);
    const rows = (
      await env.DB.prepare(
        `SELECT cell, hour_local, mood, place_type, risk, SUM(n) AS n FROM mood_counts
         WHERE city_id = ?1 AND hour_local >= ?2 GROUP BY cell, hour_local, mood, place_type, risk`,
      ).bind(city.id, cutoff).all<CounterRow>()
    ).results;
    const reasons = (
      await env.DB.prepare(
        `SELECT hour_local, mood, reason, SUM(n) AS n FROM reason_counts WHERE city_id = ?1 AND hour_local >= ?2 GROUP BY hour_local, mood, reason`,
      ).bind(city.id, cutoff).all<ReasonRow>()
    ).results;
    const { snapshot, held } = buildSnapshot({ city, rows, reasons, now, k, unlockAt });
    await putSnapshot(env, snapshot);
    if (held > 0)
      await env.DB.prepare("INSERT OR REPLACE INTO quarantine_stats (city_id, generated_at, held_n) VALUES (?1, ?2, ?3)").bind(city.id, snapshot.generated_at, held).run();

    // 3. retention: versioned files older than 48 h
    const listed = await env.SNAPSHOTS.list({ prefix: `snapshots/${city.id}/v/` });
    const old = listed.objects.map((o) => o.key).filter((key) => now - versionTime(key.split("/").pop()!.replace(".json", "")) > RETAIN_MS);
    if (old.length) await env.SNAPSHOTS.delete(old);
    // cached share cards: keep only the version that is live now
    const liveVersion = (await env.SNAPSHOTS.head(keys.latest(city.id)))?.customMetadata?.version;
    const cards = await env.SNAPSHOTS.list({ prefix: `cards/${city.id}/` });
    const staleCards = cards.objects.map((o) => o.key).filter((key) => {
      const v = key.split("/")[2];
      return !v.startsWith("seeded-") && !(liveVersion && v.endsWith(liveVersion));
    });
    if (staleCards.length) await env.SNAPSHOTS.delete(staleCards);

    out.push({ city: city.id, promoted, built: snapshot.version, held, status: snapshot.status });
  }
  return out;
}

async function putSnapshot(env: Env, s: Snapshot) {
  await env.SNAPSHOTS.put(keys.version(s.city, s.version), JSON.stringify(s), { httpMetadata: { contentType: "application/json" } });
  await env.SNAPSHOTS.put(keys.pending(s.city), JSON.stringify({ version: s.version }), { httpMetadata: { contentType: "application/json" } });
}
