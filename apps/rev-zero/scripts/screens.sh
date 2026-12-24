#!/usr/bin/env bash
# Runs a debug build in the simulator and photographs each screen in light and dark.
#
# Usage: scripts/screens.sh <RevZero.app> <output directory>
set -euo pipefail

app="$1"
out="$2"
bundle=com.taucad.revzero
mkdir -p "$out"

device="$(xcrun simctl list devices available --json | python3 -c '
import json, sys
runtimes = json.load(sys.stdin)["devices"]
phones = [(r, d) for r, ds in runtimes.items() if "iOS" in r for d in ds if d["name"].startswith("iPhone") and "Pro" in d["name"]]
print(sorted(phones, key=lambda p: (p[0], "Max" not in p[1]["name"], p[1]["name"]))[-1][1]["udid"])')"
xcrun simctl boot "$device"
trap 'xcrun simctl shutdown "$device"' EXIT
xcrun simctl bootstatus "$device" -b > /dev/null
xcrun simctl status_bar "$device" override --time 9:41 --batteryState charged --batteryLevel 100
xcrun simctl install "$device" "$app"

shoot() {
  local view="$1" look="$2" log="$out/$1-$2.log"
  xcrun simctl ui "$device" appearance "$look"
  xcrun simctl launch --terminate-running-process --stdout="$PWD/$log" --stderr="$PWD/$log" "$device" "$bundle" --demo "$view" > /dev/null
  # The app says when the view is ready; the wait after it is for the transition.
  for _ in $(seq 60); do grep -q '^demo ' "$log" 2> /dev/null && break; sleep 0.5; done
  sleep 2
  xcrun simctl io "$device" screenshot "$out/$view-$look.png" > /dev/null
  grep -q '^demo ready' "$log" || { echo "$view ($look) never became ready"; cat "$log"; return 1; }
  # Read whole before searching: a search that stops early would look like a failure.
  local running
  running="$(xcrun simctl spawn "$device" launchctl list)"
  [[ "$running" == *"$bundle"* ]] || { echo "$view ($look) is no longer running"; return 1; }
}

failed=0
for view in welcome projects model selection sliders parts conversation settings; do
  shoot "$view" light || failed=1
done
for view in assembly assembly-sliders assembly-parts assembly-shared; do shoot "$view" light || failed=1; done
# The shared file, checked and drawn by the USD tools that come with macOS. For the eye: a runner without them is no failure.
cp "$(xcrun simctl get_app_container "$device" "$bundle" data)/Documents/shared.usdz" "$out/" || failed=1
{ usdchecker --arkit "$out/shared.usdz"; usdrecord --imageWidth 1024 "$out/shared.usdz" "$out/shared.png"; } > "$out/shared-tools.txt" 2>&1 || true
cat "$out/shared-tools.txt"
for view in projects model sliders; do shoot "$view" dark || failed=1; done
# The assistant's loop on a model with a planted fault: what it was told, and the pictures it was shown.
shoot check light || failed=1
cp "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/check-*.jpg "$out/" || failed=1
cat "$out/check-light.log"
grep -q '^check: 0 replies left, problem: none' "$out/check-light.log" || failed=1
# Last, because its camera question stays on top of whatever comes next.
shoot room light || failed=1
cat "$out"/*.log | grep -E "^(demo|shared)" | sort -u || true
if ls ~/Library/Logs/DiagnosticReports/RevZero*.ips > /dev/null 2>&1; then
  cp ~/Library/Logs/DiagnosticReports/RevZero*.ips "$out/"
  failed=1
fi
exit "$failed"
