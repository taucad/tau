#!/usr/bin/env bash
# Archives the app, signs it with Apple's cloud signing and uploads it to TestFlight.
#
# Usage: scripts/testflight.sh <build number>
#
# Needs APP_STORE_CONNECT_KEY_P8_BASE64, APP_STORE_CONNECT_KEY_ID, APP_STORE_CONNECT_ISSUER_ID and
# APPLE_TEAM_ID. Without a key it builds the archive and stops, so the release build is still checked.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
build="$1"
archive=build/RevZero.xcarchive

quiet() {
  local log="build/$1.log"
  shift
  "$@" > "$log" 2>&1 || { grep -E "error:|ERROR" "$log" | sort -u | head -40; tail -20 "$log"; exit 1; }
}

mkdir -p build
# Signed at export: signing the archive too would need a development certificate and a registered phone.
quiet archive xcodebuild archive -project RevZero.xcodeproj -scheme RevZero -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$archive" \
  CURRENT_PROJECT_VERSION="$build" CODE_SIGNING_ALLOWED=NO
echo "Archived build $build"

if [[ -z "${APP_STORE_CONNECT_KEY_P8_BASE64:-}" ]]; then
  echo "::warning::No App Store Connect key is set for the rev-zero environment, so nothing was uploaded."
  exit 0
fi

private="$(mktemp -d)"
trap 'rm -rf "$private"' EXIT
key="$private/AuthKey_$APP_STORE_CONNECT_KEY_ID.p8"
(umask 077 && printf %s "$APP_STORE_CONNECT_KEY_P8_BASE64" | base64 --decode > "$key")

# Internal testing only: such a build cannot reach outside testers or the App Store, by accident or otherwise.
cat > "$private/options.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>$APPLE_TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>testFlightInternalTestingOnly</key><true/>
</dict></plist>
PLIST

quiet upload xcodebuild -exportArchive -archivePath "$archive" -exportPath build/export \
  -exportOptionsPlist "$private/options.plist" -allowProvisioningUpdates \
  -authenticationKeyPath "$key" -authenticationKeyID "$APP_STORE_CONNECT_KEY_ID" \
  -authenticationKeyIssuerID "$APP_STORE_CONNECT_ISSUER_ID"
echo "Uploaded build $build to TestFlight"
# What it takes on a phone, before the App Store packs it.
du -sh "$archive"/Products/Applications/*.app "$archive"/Products/Applications/*.app/* | sort -rh | head -6 || true
