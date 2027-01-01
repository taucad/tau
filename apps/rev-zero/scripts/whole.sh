#!/usr/bin/env bash
# Refuses an app that holds a property list as it is in the project. Apple takes the folder around it for a second app and
# says so only after an upload. Refuses one without the image for a board, too, which would say so only on a desk.
#
# Usage: scripts/whole.sh <app>
set -euo pipefail

# shellcheck disable=SC2016 # The words are looked for as they are.
if raw="$(grep -rlF '$(PRODUCT_' --include=Info.plist "$1")"; then
  echo "::error::A property list went into the app as it is in the project: $raw"
  exit 1
fi

image="$(find "$1" -name rev0-pico-w.bin)"
if [[ ! -f "$image" || "$(shasum -a 256 "$image" | cut -d' ' -f1)" != "$(cut -d' ' -f1 "$(dirname "${BASH_SOURCE[0]}")/../firmware/pico-w/image.sha256")" ]]; then
  echo "::error::The app has no image for a Pico W, or another than firmware/pico-w/image.sha256 says. See scripts/firmware.sh."
  exit 1
fi
