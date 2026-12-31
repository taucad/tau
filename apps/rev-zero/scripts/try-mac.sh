#!/usr/bin/env bash
set -uo pipefail
app="$(cd "$1" && pwd)"; folder="$2"; mkdir -p "$folder"
rights="$(mktemp)"
codesign --display --entitlements - --xml "$app" > "$rights"
plutil -remove 'com\.apple\.developer\.associated-domains' "$rights"
codesign --force --sign - --entitlements "$rights" "$app"
for tried in as-is no-list no-panel same-text model-frame stack-frame column model-frame-column; do
  log="$folder/$tried.log"
  "$app/Contents/MacOS/Rev0" -tour YES -try "$tried" -appearance light > "$log" 2>&1 &
  running=$!
  for _ in $(seq 90); do
    kill -0 "$running" 2> /dev/null || break
    ! grep -q '^tour-end' "$log" || break
    sleep 1
  done
  echo "== $tried"
  grep -E '^(trying|stood|tour)' "$log" | grep -v '^tour-drawn' | tail -3 | cut -c1-200
  grep '^stood' "$log" | head -3
  grep -m1 -o 'Terminating app.*' "$log" | cut -c1-200
  grep '^tour-drawn ' "$log" | while read -r _ name data; do base64 --decode <<< "$data" > "$folder/$name.png"; done
  sed -i '' '/^tour-drawn /d' "$log"
  kill "$running" 2> /dev/null; wait "$running" 2> /dev/null
done
true
