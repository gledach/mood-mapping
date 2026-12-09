import { CITIES } from "../src/config";
import { cityName, detectLang, tr, type Lang } from "../src/i18n";
import type { Env } from "./env";

/** Accept-Language → ordered language tags (q-values respected, roughly). */
export function acceptLanguages(h: string | null): string[] {
  if (!h) return [];
  return h.split(",").map((p) => {
    const [tag, ...rest] = p.trim().split(";");
    const q = Number(rest.find((r) => r.trim().startsWith("q="))?.split("=")[1] ?? 1);
    return { tag: tag.trim(), q: Number.isFinite(q) ? q : 0 };
  }).filter((x) => x.tag && x.q > 0).sort((a, b) => b.q - a.q).map((x) => x.tag);
}

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** Open Graph + Twitter tags. Live: the Worker renders /card/{city}.png; demo: pre-rendered static PNG and share page. */
export function ogTags(origin: string, city: string, lang: Lang, opts: { image?: string; page?: string } = {}): string {
  const name = cityName(city, lang);
  const page = opts.page ?? `${origin}/?city=${city}&lang=${lang}`;
  const img = opts.image ?? `${origin}/card/${city}.png?lang=${lang}`;
  const title = `${tr(lang, "embed.title", { city: name })} · Mood Mapping`;
  const desc = tr(lang, "meta.description");
  const alt = `${tr(lang, "embed.title", { city: name })}: ${tr(lang, "share.note")}`;
  return [
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Mood Mapping">`,
    `<meta property="og:title" content="${attr(title)}">`,
    `<meta property="og:description" content="${attr(desc)}">`,
    `<meta property="og:url" content="${attr(page)}">`,
    `<meta property="og:locale" content="${lang === "de" ? "de_DE" : "en_GB"}">`,
    `<meta property="og:image" content="${attr(img)}">`,
    `<meta property="og:image:type" content="image/png">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="${attr(alt)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${attr(title)}">`,
    `<meta name="twitter:description" content="${attr(desc)}">`,
    `<meta name="twitter:image" content="${attr(img)}">`,
  ].join("\n  ");
}

/** The app shell with Open Graph tags for the city and language in the URL (no R2/D1 read on page views). */
export async function serveShell(req: Request, env: Env, url: URL): Promise<Response> {
  const res = await env.ASSETS.fetch(req);
  if (!(res.headers.get("content-type") ?? "").includes("text/html") || res.status !== 200) return res;
  const cityParam = url.searchParams.get("city") ?? "";
  const city = CITIES.some((c) => c.id === cityParam) ? cityParam : "munich";
  const lang = detectLang(url.searchParams.get("lang"), acceptLanguages(req.headers.get("accept-language")));
  const out = new HTMLRewriter()
    .on("html", { element: (e) => { e.setAttribute("lang", lang); } })
    .on("head", { element: (e) => { e.append("\n  " + ogTags(url.origin, city, lang) + "\n", { html: true }); } })
    .transform(res);
  const h = new Headers(out.headers);
  h.delete("etag");
  h.set("cache-control", "no-cache");
  h.append("vary", "accept-language");
  return new Response(out.body, { status: 200, headers: h });
}
