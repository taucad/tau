#!/usr/bin/env bash
# Puts the image for a Pico W where every build of the app finds it: content/firmware/rev0-pico-w.bin.
#
#   scripts/firmware.sh         builds it
#   scripts/firmware.sh fetch   for CI: takes the one that the job "Board's file" built, or an earlier run
#
# The image is not in git. Either way it has to have the sum in firmware/pico-w/image.sha256, which the app compares with
# too, so it does not matter which run a fetched one comes from.
#
# Building needs what firmware/pico-w/README.md says: Rust through rustup, curl and Python 3.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

image=content/firmware/rev0-pico-w.bin
if [[ "${1:-}" == fetch ]]; then
  # What a workflow reads of `kept.sh` is not for this step.
  GITHUB_OUTPUT=/dev/null scripts/kept.sh fetch firmware linux
  [[ -f "$image" ]] || { echo "::error::No run has kept the board's file. Start the job \"Board's file\" of this change again."; exit 1; }
else
  firmware/pico-w/tools/build.sh
  cp firmware/pico-w/out/rev0-pico-w.bin "$image"
fi
wanted="$(cut -d' ' -f1 firmware/pico-w/image.sha256)"
found="$(shasum -a 256 "$image" | cut -d' ' -f1)"
if [[ "$found" != "$wanted" ]]; then
  rm "$image"
  echo "The image is not the one that the app was made with: $found, and firmware/pico-w/image.sha256 has $wanted." >&2
  exit 1
fi
echo "$image is there."
