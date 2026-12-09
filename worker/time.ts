/** '2026-12-09T14' in the city's own time zone. Hour granularity only, by design. */
export function hourLocal(now: number, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(now))
    .reduce<Record<string, string>>((a, p) => ((a[p.type] = p.value), a), {});
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}`;
}

/** 'YYYY-MM-DD' plus n calendar days (pure date arithmetic, no time zone involved). */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * The published 4-week pattern covers the WINDOW_DAYS full local days before today: [start, today).
 * It does not move during the day, so every hex keeps the same level (own hex, rolled up, hidden) until midnight.
 */
export function patternRange(now: number, tz: string, days: number): { today: string; start: string; cutoff: string } {
  const today = hourLocal(now, tz).slice(0, 10);
  const start = addDays(today, -days);
  return { today, start, cutoff: `${start}T00` };
}
