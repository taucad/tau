#!/usr/bin/env bash
set -uo pipefail
mkdir -p trial/out
device="$(xcrun simctl list devices available --json | python3 -c '
import json, sys
ds = json.load(sys.stdin)["devices"]
f = [(r, d) for r, v in ds.items() if "iOS" in r for d in v if d["name"].startswith("iPhone") and "Pro" in d["name"]]
print(sorted(f, key=lambda p: (p[0], "Max" not in p[1]["name"], p[1]["name"]))[-1][1]["udid"])')"
xcrun simctl bootstatus "$device" -b > /dev/null
xcrun simctl install "$device" RevZero.app || exit 1
HOMEBREW_NO_AUTO_UPDATE=1 brew install -q xcodegen > /dev/null
(cd trial && xcodegen generate)
xcodebuild build-for-testing -project trial/Trial.xcodeproj -scheme Trial -destination "id=$device" -derivedDataPath trial/build CODE_SIGNING_ALLOWED=NO > trial/out/build.log 2>&1 || { tail -40 trial/out/build.log; exit 1; }
xcrun simctl io "$device" recordVideo --codec h264 trial/out/video.mp4 &
video=$!
xcrun simctl spawn "$device" log stream --level debug --predicate 'process == "RevZero" AND (eventMessage CONTAINS "TRIALSHARE" OR eventMessage CONTAINS "present" OR eventMessage CONTAINS "Present")' > trial/out/app.log 2>&1 &
logs=$!
xcodebuild test-without-building -project trial/Trial.xcodeproj -scheme Trial -destination "id=$device" -derivedDataPath trial/build -resultBundlePath trial/result.xcresult > trial/out/test.log 2>&1
code=$?
kill $logs; kill -INT $video; wait $video
grep -E 'TRIAL|error|passed|failed' trial/out/test.log | head -80
xcrun xcresulttool export attachments --path trial/result.xcresult --output-path trial/out/shots
exit $code
