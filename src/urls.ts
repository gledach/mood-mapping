import type { Lang } from "./i18n";

/**
 * Links the share dialog hands out.
 * Demo build: static pages generated at build time (scripts/build-static.ts) with Open Graph tags and a pre-rendered card.
 * Live build: the Worker renders cards and embeds on request and adds Open Graph tags to "/?city=…&lang=…".
 */
export const shareUrl = (origin: string, city: string, lang: Lang) =>
  __LIVE__ ? `${origin}/?city=${city}&lang=${lang}` : `${origin}/share/${city}-${lang}/`;

export const embedUrl = (origin: string, city: string, lang: Lang) =>
  __LIVE__ ? `${origin}/embed/${city}?lang=${lang}` : `${origin}/embed/${city}/${lang === "de" ? "de/" : ""}`;
