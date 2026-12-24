#!/usr/bin/env bash
# Puts real requests to a real model through a debug build in the simulator, and keeps what happened.
# Costs money: `REV_ZERO_TRIAL_DOLLARS` is where it stops.
#
# Usage: REV_ZERO_TRIAL_KEY=… REV_ZERO_TRIAL_DOLLARS=5 scripts/trial.sh <RevZero.app> <output directory>
set -euo pipefail

app="$1"
out="$2"
bundle=com.taucad.revzero
: "${REV_ZERO_TRIAL_KEY:?There is no key for the model provider}"
mkdir -p "$out"

device="$(xcrun simctl list devices available --json | python3 -c '
import json, sys
runtimes = json.load(sys.stdin)["devices"]
phones = [(r, d) for r, ds in runtimes.items() if "iOS" in r for d in ds if d["name"].startswith("iPhone") and "Pro" in d["name"]]
print(sorted(phones, key=lambda p: (p[0], "Max" not in p[1]["name"], p[1]["name"]))[-1][1]["udid"])')"
trap 'xcrun simctl shutdown "$device"' EXIT
xcrun simctl bootstatus "$device" -b > /dev/null
xcrun simctl install "$device" "$app"

# simctl hands the app every variable with this prefix.
SIMCTL_CHILD_REV_ZERO_TRIAL_KEY="$REV_ZERO_TRIAL_KEY" SIMCTL_CHILD_REV_ZERO_TRIAL_DOLLARS="${REV_ZERO_TRIAL_DOLLARS:-5}" \
  xcrun simctl launch --stdout="$PWD/$out/trial.log" --stderr="$PWD/$out/trial.log" "$device" "$bundle" --demo trial > /dev/null

for _ in $(seq 360); do
  grep -q '^demo ' "$out/trial.log" 2> /dev/null && break
  # Whole before searching, as in screens.sh.
  running="$(xcrun simctl spawn "$device" launchctl list)"
  [[ "$running" == *"$bundle"* ]] || break
  sleep 10
done
cp "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/trial-* "$out/" || true
cat "$out/trial.log"
grep -q '^demo ready: trial' "$out/trial.log"
