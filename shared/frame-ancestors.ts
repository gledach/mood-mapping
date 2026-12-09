/**
 * Who may embed the widget (and hotlink the basemap tiles).
 * Used at build time (static `_headers`, tile allowlist baked into the demo Worker) and by the live Worker at runtime.
 *
 * Configure with the environment variable EMBED_FRAME_ANCESTORS: a space- or comma-separated list of origins,
 * optionally with a subdomain wildcard (https://*.example.com). "'self'" (same origin as the widget) is always included.
 */

export const DEFAULT_FRAME_ANCESTORS = [
  "https://moodmap.apsolut.dev",
  "https://*.apsolut.dev",
  "https://gledach.de",
  "https://www.gledach.de",
  "https://aleksandarperisic.com",
  "https://www.aleksandarperisic.com",
];

const SOURCE = /^(https:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?|http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?)$/i;

/** Parse and validate the env value; empty/undefined → default list. Throws on anything that isn't an origin. */
export function parseFrameAncestors(value: string | undefined | null): string[] {
  const items = (value ?? "").split(/[\s,]+/).map((s) => s.trim().replace(/\/+$/, "")).filter((s) => s && s !== "'self'" && s !== "*");
  const list = items.length ? items : DEFAULT_FRAME_ANCESTORS;
  for (const s of list) if (!SOURCE.test(s)) throw new Error(`EMBED_FRAME_ANCESTORS: "${s}" is not an origin like https://example.com or https://*.example.com`);
  return ["'self'", ...new Set(list.map((s) => s.toLowerCase()))];
}

/** Does an origin (scheme://host[:port]) match one of the allowlist sources? */
export function originAllowed(origin: string, sources: readonly string[]): boolean {
  let o: URL;
  try { o = new URL(origin); } catch { return false; }
  if (o.pathname !== "/" || o.search || o.hash) return false;
  const cand = `${o.protocol}//${o.host}`.toLowerCase();
  for (const s of sources) {
    if (s === "'self'") continue;
    if (s === cand) return true;
    const m = /^(https?):\/\/\*\.(.+)$/.exec(s);
    if (m && o.protocol === `${m[1]}:` && o.host.endsWith("." + m[2]) && o.host.length > m[2].length + 1) return true;
  }
  return false;
}

/**
 * Hotlink guard for the basemap. Costs a few header reads and string comparisons (well under 0.1 ms CPU).
 * - Browser says the request is same-origin, or a direct navigation (Sec-Fetch-Site: same-origin | none): allow.
 * - Otherwise (cross-site / same-site, or no Sec-Fetch-Site e.g. curl): allow only if Origin, else Referer,
 *   is our own origin or on the embed allowlist.
 * - No browser metadata and no Origin/Referer (curl, scripts): allowed only when TILE_ALLOW_NO_ORIGIN is not "false".
 */
export function tileRequestAllowed(req: Request, url: URL, allowlist: readonly string[], allowNoOrigin = true): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site === "same-origin" || site === "none") return true;
  const src = req.headers.get("origin") ?? req.headers.get("referer");
  if (src) {
    let o: URL;
    try { o = new URL(src); } catch { return false; }
    if (o.origin === url.origin) return true;
    return originAllowed(o.origin, allowlist);
  }
  if (site) return false; // browser told us it's cross-site but sent no origin
  return allowNoOrigin;
}
