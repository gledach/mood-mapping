import type { Env } from "./env";

/** Cloudflare's documented dummy secret that always passes. Preview only; see TURNSTILE_TEST_MODE. */
export const TEST_SECRET_ALWAYS_PASS = "1x0000000000000000000000000000000AA";
export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export function turnstileSecret(env: Env): string | null {
  // TODO(Alek): add the real secret with `wrangler secret put TURNSTILE_SECRET_KEY` (secure secret field),
  // set the real TURNSTILE_SITE_KEY in wrangler.jsonc, and set TURNSTILE_TEST_MODE to "false" for production.
  if (env.TURNSTILE_SECRET_KEY) return env.TURNSTILE_SECRET_KEY;
  if (env.TURNSTILE_TEST_MODE === "true") return TEST_SECRET_ALWAYS_PASS;
  return null;
}

export interface TurnstileResult { ok: boolean; codes: string[] }

/**
 * Server-side Siteverify. We deliberately do not send `remoteip` (Cloudflare already sees the connection; we keep
 * the visitor's address out of our own calls). With a real key we also check hostname and action.
 */
export async function verifyTurnstile(env: Env, token: string, expectedHost: string): Promise<TurnstileResult> {
  const secret = turnstileSecret(env);
  if (!secret) return { ok: false, codes: ["not-configured"] };
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  form.append("idempotency_key", crypto.randomUUID());
  let data: { success?: boolean; hostname?: string; action?: string; "error-codes"?: string[] };
  try {
    const res = await fetch(SITEVERIFY_URL, { method: "POST", body: form });
    data = await res.json();
  } catch {
    return { ok: false, codes: ["siteverify-unreachable"] };
  }
  if (!data.success) return { ok: false, codes: data["error-codes"] ?? ["failed"] };
  const testMode = secret === TEST_SECRET_ALWAYS_PASS;
  if (!testMode) {
    if (data.hostname !== expectedHost) return { ok: false, codes: ["hostname-mismatch"] };
    if (data.action && data.action !== "submit-mood") return { ok: false, codes: ["action-mismatch"] };
  }
  return { ok: true, codes: [] };
}
