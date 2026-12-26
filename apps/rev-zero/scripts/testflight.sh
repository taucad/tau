#!/usr/bin/env bash
# Builds the app for a phone, and signs it with Apple's cloud signing and uploads it to TestFlight.
#
# Usage: scripts/testflight.sh archive                 builds build/RevZero.xcarchive, unsigned
#        scripts/testflight.sh upload <build number>   numbers, signs and uploads it
#
# An upload needs APP_STORE_CONNECT_KEY_P8_BASE64, APP_STORE_CONNECT_KEY_ID, APP_STORE_CONNECT_ISSUER_ID and
# APPLE_TEAM_ID.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
action="$1"
archive=build/RevZero.xcarchive

quiet() {
  local log="build/$1.log"
  shift
  "$@" > "$log" 2>&1 || { grep -E "error:|ERROR" "$log" | sort -u | head -40; tail -20 "$log"; exit 1; }
}

mkdir -p build
if [[ "$action" == archive ]]; then
  # Signed at export: signing the archive too would need a development certificate and a registered phone.
  quiet archive xcodebuild archive -project RevZero.xcodeproj -scheme RevZero -configuration Release \
    -destination 'generic/platform=iOS' -archivePath "$archive" CODE_SIGNING_ALLOWED=NO \
    -clonedSourcePackagesDirPath build/packages \
    COMPILATION_CACHE_ENABLE_CACHING=YES COMPILATION_CACHE_CAS_PATH="$PWD/build/compiled"
  exit 0
fi

[[ "$action" == upload ]] || { echo "usage: $0 archive | upload <build number>" >&2; exit 2; }
build="$2"
if [[ -z "${APP_STORE_CONNECT_KEY_P8_BASE64:-}" ]]; then
  echo "::warning::No App Store Connect key is set for the rev-zero environment, so nothing was uploaded."
  exit 0
fi

# Numbered here, so that one archive serves the pull request that built it and the merge that uploads it.
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $build" "$archive/Products/Applications/RevZero.app/Info.plist"
/usr/libexec/PlistBuddy -c "Set :ApplicationProperties:CFBundleVersion $build" "$archive/Info.plist"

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
