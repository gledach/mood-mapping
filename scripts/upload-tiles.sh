#!/usr/bin/env bash
# Upload the basemap extracts to the EU-jurisdiction R2 bucket that the Worker reads (binding TILES in wrangler.jsonc).
# Needs `wrangler login` (or CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID in the environment).
set -euo pipefail
cd "$(dirname "$0")/.."
BUCKET="${TILES_BUCKET:-mood-mapping-tiles}"

# create the bucket once (R2's free tier covers this; creation is a no-op error if it already exists)
pnpm exec wrangler r2 bucket create "$BUCKET" --jurisdiction eu 2>&1 | grep -v "already exists" || true

for f in region world; do
  [ -f "public/tiles/$f.pmtiles" ] || { echo "public/tiles/$f.pmtiles missing: run pnpm tiles:fetch first" >&2; exit 1; }
  pnpm exec wrangler r2 object put "$BUCKET/$f.pmtiles" --file "public/tiles/$f.pmtiles" \
    --jurisdiction eu --remote --content-type application/octet-stream
done
