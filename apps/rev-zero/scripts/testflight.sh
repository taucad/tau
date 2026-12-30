#!/usr/bin/env bash
# Builds the app for a phone or for a Mac, and signs it with Apple's cloud signing and uploads it to TestFlight.
#
# Usage: scripts/testflight.sh archive [mac]                 builds the archive, unsigned
#        scripts/testflight.sh upload <build number> [mac]   numbers, signs and uploads it
#
# An upload needs APP_STORE_CONNECT_KEY_P8_BASE64, APP_STORE_CONNECT_KEY_ID, APP_STORE_CONNECT_ISSUER_ID and
# APPLE_TEAM_ID.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
action="$1"
if [[ "${!#}" == mac ]]; then
  scheme=RevZeroMac destination='generic/platform=macOS' rights=Mac/RevZeroMac.entitlements needed=app-sandbox
  archive=build/RevZeroMac.xcarchive
  bundle="$archive/Products/Applications/Rev0.app"
  info="$bundle/Contents/Info.plist"
else
  scheme=RevZero destination='generic/platform=iOS' rights=App/RevZero.entitlements needed=increased-memory-limit
  archive=build/RevZero.xcarchive
  bundle="$archive/Products/Applications/RevZero.app"
  info="$bundle/Info.plist"
fi

quiet() {
  local log="build/$1.log"
  shift
  "$@" > "$log" 2>&1 || { grep -E "error:|ERROR" "$log" | sort -u | head -40; tail -20 "$log"; exit 1; }
}

# An archive without a signature says nothing of the entitlements, and the export signs only what the archive asks for.
# Again after each change to the app's files.
entitle() { codesign --force --sign - --entitlements "$rights" "$bundle"; }

mkdir -p build
if [[ "$action" == archive ]]; then
  # Signed at export: signing the archive too would need a development certificate and a registered phone.
  quiet archive xcodebuild archive -project RevZero.xcodeproj -scheme "$scheme" -configuration Release \
    -destination "$destination" -archivePath "$archive" CODE_SIGNING_ALLOWED=NO \
    -clonedSourcePackagesDirPath build/packages \
    COMPILATION_CACHE_ENABLE_CACHING=YES COMPILATION_CACHE_CAS_PATH="$PWD/build/compiled"
  entitle
  # Apple refuses an app that holds the raw property list of another one, and says so only after an upload.
  if raw="$(grep -rlF '$(PRODUCT_' --include=Info.plist "$bundle")"; then
    echo "::error::A property list went into the app as it is in the project: $raw"
    exit 1
  fi
  # Seen in every pull request, so that a fault here is not first met by an upload.
  codesign --display --entitlements - "$bundle" | grep "$needed" > /dev/null
  exit 0
fi

[[ "$action" == upload ]] || { echo "usage: $0 archive [mac] | upload <build number> [mac]" >&2; exit 2; }
build="$2"
if [[ -z "${APP_STORE_CONNECT_KEY_P8_BASE64:-}" ]]; then
  echo "::warning::No App Store Connect key is set for the rev-zero environment, so nothing was uploaded."
  exit 0
fi

# Numbered here, so that one archive serves the pull request that built it and the merge that uploads it.
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $build" "$info"
/usr/libexec/PlistBuddy -c "Set :ApplicationProperties:CFBundleVersion $build" "$archive/Info.plist"
entitle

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

upload() {
  xcodebuild -exportArchive -archivePath "$archive" -exportPath build/export \
    -exportOptionsPlist "$private/options.plist" -allowProvisioningUpdates \
    -authenticationKeyPath "$key" -authenticationKeyID "$APP_STORE_CONNECT_KEY_ID" \
    -authenticationKeyIssuerID "$APP_STORE_CONNECT_ISSUER_ID"
}
# Apple has to allow the app the extra memory and the links. Without that a build still goes out: large models say they
# do not fit, and links open in the browser.
if ! upload > build/upload.log 2>&1; then
  # Until the owner has added macOS to the app in App Store Connect, Apple has no place for this build.
  if [[ "$scheme" == RevZeroMac ]] && grep -qi 'no suitable application record' build/upload.log; then
    echo "::warning::The app in App Store Connect has no macOS platform yet, so the Mac build $build was not uploaded."
    exit 0
  fi
  if ! grep -qi 'increased-memory-limit\|increased memory\|associated.domains' build/upload.log; then
    grep -E "error:|ERROR" build/upload.log | sort -u | head -40 || true
    tail -20 build/upload.log
    exit 1
  fi
  echo "::warning::Apple did not allow the memory or the link entitlement for this app, so build $build goes without them."
  grep -i 'memory\|associated' build/upload.log | sort -u | head -5
  # A Mac app without its sandbox is refused, so only the ones that Apple named go.
  bare="$private/bare.entitlements"
  cp "$rights" "$bare"
  plutil -remove 'com\.apple\.developer\.associated-domains' "$bare" || true
  plutil -remove 'com\.apple\.developer\.kernel\.increased-memory-limit' "$bare" || true
  codesign --force --sign - --entitlements "$bare" "$bundle"
  quiet upload upload
fi
echo "Uploaded build $build to TestFlight"
# What it takes on a phone, before the App Store packs it.
du -sh "$archive"/Products/Applications/*.app "$archive"/Products/Applications/*.app/* | sort -rh | head -6 || true
