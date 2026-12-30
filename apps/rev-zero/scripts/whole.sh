#!/usr/bin/env bash
# Refuses an app that holds a property list as it is in the project. Apple takes the folder around it for a second app and
# says so only after an upload.
#
# Usage: scripts/whole.sh <app>
set -euo pipefail

# shellcheck disable=SC2016 # The words are looked for as they are.
if raw="$(grep -rlF '$(PRODUCT_' --include=Info.plist "$1")"; then
  echo "::error::A property list went into the app as it is in the project: $raw"
  exit 1
fi
