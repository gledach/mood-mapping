#!/usr/bin/env bash
# CI helper: copy the basemap extracts from the deployed preview (same files as in R2) into public/tiles.
set -euo pipefail
BASE="${PREVIEW_URL:-https://mood-mapping-preview.fizikaneri.workers.dev}"
mkdir -p public/tiles
for f in region world; do curl -fsSL "$BASE/tiles/$f.pmtiles" -o "public/tiles/$f.pmtiles"; done
ls -la public/tiles
