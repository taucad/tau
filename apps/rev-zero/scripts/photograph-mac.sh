#!/usr/bin/env bash
# For CI. Opens the Mac app, has it go through its screens (`Mac/Tour.swift`) and takes pictures, light and dark. Fails when
# the app does not stay open.
#
# Usage: scripts/photograph-mac.sh <Rev0.app> <folder>
set -euo pipefail

app="$(cd "$1" && pwd)"
folder="$2"
mkdir -p "$folder"

# macOS stops an app at once that says it opens links without a profile from Apple. Nobody but this script runs this one.
rights="$(mktemp)"
codesign --display --entitlements - --xml "$app" > "$rights"
plutil -remove 'com\.apple\.developer\.associated-domains' "$rights"
codesign --force --sign - --entitlements "$rights" "$app"

for run in light:0 light:1 light:2 light:3 light:4 light:5 light:6 light:7 dark:2; do
  look="${run%:*}"
  way="${run#*:}"
  log="$folder/$look-$way.log"
  style="$([[ $look == dark ]] && echo Dark || echo Light)"
  "$app/Contents/MacOS/Rev0" -tour YES -way "$way" -appearance "$look" -AppleInterfaceStyle "$style" > "$log" 2>&1 &
  running=$!
  shown=0
  for _ in $(seq 300); do
    if ! kill -0 "$running" 2> /dev/null; then
      echo "The app closed by itself:"
      cut -c1-300 "$log" | tail -40
      tail -80 "$(ls -t ~/Library/Logs/DiagnosticReports/Rev0* 2> /dev/null | head -1)" 2> /dev/null | cut -c1-2000 || true
      exit 1
    fi
    names="$(sed -n 's/^tour //p' "$log" | tr ' ' -)"
    while [[ $shown -lt $(grep -c . <<< "$names" || true) ]]; do
      shown=$((shown + 1))
      screencapture -x "$folder/$look-$(sed -n "${shown}p" <<< "$names").png" || echo "This Mac does not let the script see its screen."
    done
    ! grep -q '^tour-end' "$log" || break
    sleep 1
  done
  grep -q '^tour-end' "$log" || { echo "The tour did not come to its end:"; cut -c1-300 "$log" | tail -40; exit 1; }
  { grep '^tour-drawn ' "$log" || true; } | while read -r _ name data; do base64 --decode <<< "$data" > "$folder/$look-$name-drawn.png"; done
  sed -i '' '/^tour-drawn /d' "$log"
  kill "$running"
  wait "$running" 2> /dev/null || true
done
