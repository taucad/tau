#!/usr/bin/env bash
# Runs a debug build in the simulator and photographs each screen in light and dark.
#
# Usage: scripts/screens.sh <RevZero.app> <output directory>
set -euo pipefail

app="$1"
out="$2"
bundle=com.taucad.tau.revzero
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
  sleep 5
  xcrun simctl io "$device" screenshot "$out/$view-$look.png" > /dev/null
  # A crash leaves the home screen in the picture; say so instead of passing.
  xcrun simctl spawn "$device" launchctl list | grep -q "$bundle" || { echo "$view ($look) crashed"; cat "$log"; return 1; }
}

failed=0
for view in welcome projects model selection sliders parts conversation settings room; do
  shoot "$view" light || failed=1
done
for view in projects model sliders; do shoot "$view" dark || failed=1; done
cat "$out"/*.log | grep -E "^demo" | sort -u || true
if ls ~/Library/Logs/DiagnosticReports/RevZero*.ips > /dev/null 2>&1; then
  cp ~/Library/Logs/DiagnosticReports/RevZero*.ips "$out/"
  failed=1
fi
exit "$failed"
