#!/usr/bin/env bash
# Build all macOS icon sizes from the committed 1024px transparent master.
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/.." && pwd)"
icon_tmp="$(mktemp -d)"
trap 'rm -rf "$icon_tmp"' EXIT
icon_set="$icon_tmp/A6.iconset"
mkdir -p "$icon_set"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$repo_root/desktop/icon.png" --out "$icon_set/icon_${size}x${size}.png" >/dev/null
  retina=$((size * 2))
  sips -z "$retina" "$retina" "$repo_root/desktop/icon.png" --out "$icon_set/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$icon_set" -o "$repo_root/desktop/icon.icns"
