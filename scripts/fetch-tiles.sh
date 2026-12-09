#!/usr/bin/env bash
# Build the self-hosted Protomaps basemap extracts into public/tiles (git-ignored).
#   region.pmtiles: Munich + Starnberg, z0-13 (~14 MB)    world.pmtiles: the whole world, z0-4 (~6 MB)
# Data © OpenStreetMap contributors (ODbL) via the Protomaps daily build, see NOTICE.md.
#
# Needs the go-pmtiles CLI. If `pmtiles` is not on PATH, this script downloads it to .tools/ (Linux and macOS).
# Windows: download pmtiles.exe from https://github.com/protomaps/go-pmtiles/releases, put it on PATH, run in Git Bash/WSL.
# Daily builds are kept for about a week, so by default the newest one of the last 7 days is used.
# Usage: scripts/fetch-tiles.sh [YYYYMMDD]        then:  pnpm tiles:upload
set -euo pipefail
cd "$(dirname "$0")/.."

PMTILES="$(command -v pmtiles || true)"
if [ -z "$PMTILES" ]; then
  PMTILES=".tools/pmtiles"
  if [ ! -x "$PMTILES" ]; then
    case "$(uname -s)-$(uname -m)" in
      Linux-x86_64) asset="Linux_x86_64" ;;
      Linux-aarch64|Linux-arm64) asset="Linux_arm64" ;;
      Darwin-x86_64) asset="Darwin_x86_64" ;;
      Darwin-arm64) asset="Darwin_arm64" ;;
      *) echo "Please install pmtiles from https://github.com/protomaps/go-pmtiles/releases" >&2; exit 1 ;;
    esac
    ver="1.31.2"
    mkdir -p .tools
    curl -fsSL "https://github.com/protomaps/go-pmtiles/releases/download/v${ver}/go-pmtiles_${ver}_${asset}.tar.gz" | tar xz -C .tools pmtiles
  fi
fi

BUILD="${1:-}"
if [ -z "$BUILD" ]; then
  for i in 0 1 2 3 4 5 6; do
    d="$(date -u -d "-$i day" +%Y%m%d 2>/dev/null || date -u -v-"$i"d +%Y%m%d)"
    if curl -fsI "https://build.protomaps.com/${d}.pmtiles" >/dev/null 2>&1; then BUILD="$d"; break; fi
  done
fi
[ -n "$BUILD" ] || { echo "No Protomaps build found for the last 7 days; pass one: scripts/fetch-tiles.sh YYYYMMDD" >&2; exit 1; }

SRC="https://build.protomaps.com/${BUILD}.pmtiles"
echo "Using Protomaps build ${BUILD}"
mkdir -p public/tiles
"$PMTILES" extract "$SRC" public/tiles/region.pmtiles --bbox=11.20,47.88,11.78,48.26 --maxzoom=13
"$PMTILES" extract "$SRC" public/tiles/world.pmtiles --maxzoom=4
ls -la public/tiles
