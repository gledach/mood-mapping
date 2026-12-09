#!/usr/bin/env bash
# Build the self-hosted Protomaps basemap extracts used by the prototype.
#   region.pmtiles: Munich + Starnberg, z0-13 (~14 MB)   world.pmtiles: whole world, z0-4 (~6 MB)
# Needs the go-pmtiles CLI: https://github.com/protomaps/go-pmtiles/releases
# Usage: scripts/fetch-tiles.sh [YYYYMMDD]   then   scripts/upload-tiles.sh
set -euo pipefail
BUILD="${1:-$(date +%Y%m%d)}"
SRC="https://build.protomaps.com/${BUILD}.pmtiles"
mkdir -p public/tiles
pmtiles extract "$SRC" public/tiles/region.pmtiles --bbox=11.20,47.88,11.78,48.26 --maxzoom=13
pmtiles extract "$SRC" public/tiles/world.pmtiles --maxzoom=4
ls -la public/tiles
