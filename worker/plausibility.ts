import { greatCircleDistance, UNITS } from "h3-js";
import type { City } from "../src/config";

/**
 * Coarse plausibility check (concept: "Plausibility"): compare the chosen city with what the edge already knows
 * (request.cf country and approximate location). A mismatch is a risk flag that lowers the weight of the share in
 * published numbers. It never rejects (people travel, use VPNs), and nothing about the request is stored.
 */
export const MAX_KM = 120;

export function riskFor(city: City, cf: { country?: unknown; latitude?: unknown; longitude?: unknown } | undefined): 0 | 1 {
  if (!cf) return 0;
  if (typeof cf.country === "string" && cf.country && cf.country !== "T1" && cf.country !== "XX" && cf.country !== city.country) return 1;
  const lat = Number(cf.latitude), lng = Number(cf.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
    if (greatCircleDistance([lat, lng], [city.lat, city.lng], UNITS.km) > MAX_KM) return 1;
  }
  return 0;
}
