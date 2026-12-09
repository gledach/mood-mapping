import { CITIES } from "../src/config";
import type { MoodSubmission } from "./validate";
import { hourLocal } from "./time";

export { hourLocal };

/** One submission = +1 on aggregate counters, in one atomic batch. No row represents a person. */
export async function addToCounters(db: D1Database, s: MoodSubmission, now: number, risk = 0): Promise<void> {
  const city = CITIES.find((c) => c.id === s.city)!;
  const hour = hourLocal(now, city.tz);
  const stmts = [
    db
      .prepare(
        `INSERT INTO mood_counts (city_id, cell, hour_local, mood, place_type, risk, n) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1)
         ON CONFLICT (city_id, cell, hour_local, mood, place_type, risk) DO UPDATE SET n = n + 1`,
      )
      .bind(s.city, s.cell, hour, s.mood, s.place_type, risk ? 1 : 0),
    ...s.reasons.map((r) =>
      db
        .prepare(
          `INSERT INTO reason_counts (city_id, hour_local, mood, reason, n) VALUES (?1, ?2, ?3, ?4, 1)
           ON CONFLICT (city_id, hour_local, mood, reason) DO UPDATE SET n = n + 1`,
        )
        .bind(s.city, hour, s.mood, r),
    ),
  ];
  await db.batch(stmts);
}
