#!/usr/bin/env bash
# Upload the extracts to the EU-jurisdiction R2 bucket that the preview Worker reads from.
set -euo pipefail
for f in region world; do
  pnpm exec wrangler r2 object put "mood-mapping-tiles/$f.pmtiles" --file "public/tiles/$f.pmtiles" \
    --jurisdiction eu --remote --content-type application/octet-stream
done
