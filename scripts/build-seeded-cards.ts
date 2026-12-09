// Precomputes the seeded (fake) preview data the Worker uses for fallback share cards, so the Worker never runs
// the heavy seeded generator. Run: pnpm cards:seed  (output is committed: worker/seeded-cards.json)
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { getCities } from "../src/data";
import { ALL_TIME, citySummary, publish } from "../src/aggregate";

const cities = getCities();
const out: Record<string, unknown> = {};
for (const id of ["munich", "starnberg"]) {
  const c = cities[id];
  const s = citySummary(c, ALL_TIME);
  const pub = publish(c.cells, ALL_TIME, 10);
  out[id] = {
    summary: { n: Math.round(s.n), mean: +s.mean.toFixed(4), dominant: s.dominant, shares: s.shares.map((x) => +x.toFixed(4)) },
    cells: pub.filter((p) => p.summary).map((p) => [p.id, p.level === "cell" ? 8 : p.level === "r7" ? 7 : 6, Math.round(p.summary!.n), +p.summary!.mean.toFixed(4)]),
  };
}
const body = JSON.stringify(out);
const version = createHash("sha256").update(body).digest("hex").slice(0, 10);
writeFileSync(new URL("../worker/seeded-cards.json", import.meta.url), JSON.stringify({ version, cities: out }));
console.log("seeded cards", version, body.length, "bytes");
