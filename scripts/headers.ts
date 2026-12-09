/** Security headers for static assets (Cloudflare `_headers` file). Generated at build time. */

const common = [
  "Referrer-Policy: no-referrer",
  "Permissions-Policy: geolocation=(self), camera=(), microphone=(), interest-cohort=()",
  "X-Content-Type-Options: nosniff",
  "X-Robots-Tag: noindex",
];

export function appCsp(live: boolean): string {
  const turnstile = live ? " https://challenges.cloudflare.com" : "";
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval'${turnstile}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' data: blob:",
    "worker-src 'self' blob:",
    live ? "child-src blob: https://challenges.cloudflare.com" : "child-src blob:",
    live ? "frame-src https://challenges.cloudflare.com" : "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

export function headersFile(live: boolean): string {
  return `/*
  Content-Security-Policy: ${appCsp(live)}
${common.map((h) => "  " + h).join("\n")}
/tiles/*
  Cache-Control: public, max-age=86400
/basemap/*
  Cache-Control: public, max-age=86400
/sw.js
  Cache-Control: no-cache
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/card/*
  Cache-Control: public, max-age=3600
`;
}

/** Embed pages (demo build): no CSP of the app, its own strict one, framable from any site. */
export function embedHeaders(csp: string): string {
  return `/embed/*
  ! Content-Security-Policy
  Content-Security-Policy: ${csp}
  Referrer-Policy: no-referrer
  Cache-Control: public, max-age=300
`;
}
