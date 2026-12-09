# Contributing

Thanks for looking! Mood Mapping is a small, opinionated project: **an anonymous, aggregate-only mood map**. Contributions
are welcome as long as they keep that promise.

## The non-negotiables

1. **No per-person data.** No cookies, no localStorage/sessionStorage/IndexedDB IDs, no accounts, no fingerprinting. The
   server stores counters only. Opt-in device caches (offline mode) are the only exception and stay opt-in.
2. **No third-party requests** from the app or the embed (fonts, tiles, analytics, CDNs). Everything is self-hosted.
   Turnstile is the one exception, only in live mode, only at submit.
3. **k-anonymity everywhere**: every number that is published is 0 or ≥ k, and cannot be recovered by subtracting other
   published numbers. If you add a view, a filter or a total, read [docs/DISCLOSURE.md](docs/DISCLOSURE.md) and add a test.
4. **The default build stays free-plan friendly**: static assets plus the tiny tile Worker (`worker/demo.ts`), no CPU
   beyond range reads. Heavy work goes to build time (`scripts/build-static.ts`) or to `env.live`.
5. **Accessible and bilingual**: new strings go into both `en` and `de` in `src/i18n.ts` (a test checks parity); new UI
   gets axe and keyboard coverage in `tests/e2e/a11y.spec.ts`.

## Setup

```bash
pnpm install
pnpm tiles:fetch        # basemap extracts into public/tiles (needs network; see README)
pnpm dev                # http://localhost:5173
pnpm typecheck && pnpm test      # unit + Worker integration tests (Miniflare)
pnpm build && pnpm test:e2e      # Playwright on desktop and mobile viewports
```

## Pull requests

- Branch from `main`, keep changes focused, add or update tests, keep CI green.
- Run `pnpm scan:secrets` (needs [gitleaks](https://github.com/gitleaks/gitleaks)) before pushing. Never paste tokens or keys in
  issues, commits or PRs.
- Conventional, descriptive commit messages; signed commits are appreciated but not required.
- By contributing you agree that your contribution is licensed under the MIT licence of this repository.

## Translations

German copy was written by a non-native speaker and needs native review. Corrections to `src/i18n.ts` are very welcome.
To add a language, extend `LANGS`, the dictionaries and the mood, place, reason, weekday and city name tables in `src/i18n.ts`, and the language switch.

## Conduct

Be kind, assume good faith, keep discussions about the work. Harassment is not tolerated.
