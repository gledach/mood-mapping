/**
 * Live API mode (flag: ?live=1, and only in builds made with `vite build --mode live`; __LIVE__ is false in the
 * default demo build, so none of this runs and no /api request is ever made).
 * In live mode the picker posts to /api/mood after a Cloudflare Turnstile check. The map still shows
 * seeded data until the week-2 snapshot job publishes real aggregates.
 */
export interface ApiConfig { turnstile_site_key: string; cooldown_minutes: number; daily_cap: number }
export interface SubmitBody { city: string; cell?: string; mood: string; place_type?: string; reasons?: string[]; turnstile_token: string }
export type SubmitResult =
  | { kind: "ok"; nextAllowedAt: number }
  | { kind: "rate_limited"; nextAllowedAt: number | null; reason: string }
  | { kind: "error"; error: string };

declare global {
  interface Window {
    turnstile?: {
      render(el: HTMLElement, opts: Record<string, unknown>): string;
      reset(id?: string): void;
      remove(id?: string): void;
    };
  }
}

export const liveFlag = (params: URLSearchParams) => __LIVE__ && params.get("live") === "1";

export async function loadConfig(): Promise<ApiConfig | null> {
  try {
    const r = await fetch("/api/config", { headers: { accept: "application/json" } });
    if (!r.ok) return null;
    return (await r.json()) as ApiConfig;
  } catch {
    return null;
  }
}

/** Asks the server whether this browser may share again (the cooldown lives on the server, nothing on the device). */
export async function cooldownFor(city: string): Promise<number | null> {
  try {
    const r = await fetch(`/api/status?city=${encodeURIComponent(city)}`);
    const b = (await r.json()) as { allowed: boolean; next_allowed_at: number | null };
    return b.allowed ? null : b.next_allowed_at;
  } catch {
    return null;
  }
}

export async function submitMood(body: SubmitBody): Promise<SubmitResult> {
  try {
    const r = await fetch("/api/mood", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const b = (await r.json()) as { ok: boolean; error?: string; next_allowed_at?: number; reason?: string };
    if (r.ok && b.ok) return { kind: "ok", nextAllowedAt: b.next_allowed_at ?? Date.now() };
    if (r.status === 429) return { kind: "rate_limited", nextAllowedAt: b.next_allowed_at ?? null, reason: b.reason ?? "cooldown" };
    return { kind: "error", error: b.error ?? `http_${r.status}` };
  } catch {
    return { kind: "error", error: "network" };
  }
}

let scriptPromise: Promise<void> | null = null;
function loadTurnstileScript(): Promise<void> {
  // Loaded only in live mode and only when the picker reaches the submit step.
  scriptPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("turnstile_script"));
    document.head.appendChild(s);
  });
  return scriptPromise;
}

export class TurnstileField {
  private widgetId: string | null = null;
  private token: string | null = null;
  private waiters: ((t: string | null) => void)[] = [];
  constructor(private el: HTMLElement, private siteKey: string) {}

  async mount(): Promise<void> {
    await loadTurnstileScript();
    if (this.widgetId !== null) { this.reset(); return; }
    this.widgetId = window.turnstile!.render(this.el, {
      sitekey: this.siteKey,
      action: "submit-mood",
      appearance: "interaction-only",
      callback: (t: string) => { this.token = t; this.el.dataset.token = "ready"; this.flush(t); },
      "expired-callback": () => { this.token = null; delete this.el.dataset.token; },
      "error-callback": () => { this.token = null; this.flush(null); },
    });
  }

  reset() {
    this.token = null;
    delete this.el.dataset.token;
    if (this.widgetId !== null) window.turnstile?.reset(this.widgetId);
  }

  /** Resolves with a token (or null after the timeout). */
  getToken(timeoutMs = 15000): Promise<string | null> {
    if (this.token) return Promise.resolve(this.token);
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      setTimeout(() => resolve(this.token), timeoutMs);
    });
  }

  private flush(t: string | null) {
    const w = this.waiters;
    this.waiters = [];
    w.forEach((f) => f(t));
  }
}

export function timeLabel(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
