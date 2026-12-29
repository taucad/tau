#!/usr/bin/env bash
# For CI. Opens the Mac app and takes pictures of its window, light and dark. Fails when the app does not stay open.
#
# Usage: scripts/photograph-mac.sh <Rev0.app> <folder>
set -euo pipefail

app="$(cd "$1" && pwd)"
folder="$2"
mkdir -p "$folder"

for look in light dark; do
  "$app/Contents/MacOS/Rev0" -appearance "$look" > "$folder/$look.log" 2>&1 &
  running=$!
  sleep 20
  if ! kill -0 "$running" 2>/dev/null; then
    echo "The app closed by itself:"
    tail -40 "$folder/$look.log"
    exit 1
  fi
  screencapture -x "$folder/$look.png" || echo "No picture: this Mac does not let the script see its screen."
  kill "$running"
  wait "$running" 2>/dev/null || true
done
