# Security policy

Mood Mapping is a privacy-first project: the design goal is that the server never learns who feels what. Reports about
anything that weakens that are as welcome as classic vulnerabilities.

## What to report

- Ways to identify a person or a small group from published data (k-anonymity, roll-up or differencing bypasses, see
  [docs/DISCLOSURE.md](docs/DISCLOSURE.md)).
- Anything that stores or transmits more than the documented counters (coordinates, IPs, user agents, per-person rows,
  cookies, local storage, third-party requests).
- Abuse-defence bypasses (limiter, Turnstile checks, quarantine), injection, XSS, CSP bypasses, secret leaks.

## How to report

Please **do not open a public issue**. Use GitHub's private reporting:
**Security tab → "Report a vulnerability"** on [github.com/gledach/mood-mapping](https://github.com/gledach/mood-mapping/security/advisories/new).

You can expect an answer within a few days. This is a small open-source project run by one person, with no bug bounty, but
reporters are credited in the fix unless they prefer otherwise.

## Scope notes

- The default deployment is a **demo with fake data** and no API, database or user input stored anywhere. The interesting
  surface is the `live` environment (`wrangler.jsonc` → `env.live`).
- Never commit secrets. The Turnstile key in the repo is Cloudflare's public *test* key. Real keys belong in
  `wrangler secret put` or GitHub Actions secrets. CI scans the full history with gitleaks.
- Legal note: this is not legal advice. Running the live mode in the EU needs your own review of GDPR, ePrivacy
  and the German TDDDG §25 (limiter, Turnstile and Cloudflare transfers in particular).
