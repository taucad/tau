#!/usr/bin/env bash
# Puts the image for a Pico W where the app's own Debug build finds it: content/firmware/rev0-pico-w.bin.
#
#   scripts/firmware.sh
#
# Only for a build of your own. The image holds the firmware of the radio's chip, and nobody has yet said that it may be
# passed on (ELC-Q8), so git ignores it, no workflow runs this, and Release builds leave the folder out.
#
# Needs what firmware/pico-w/README.md says: Rust through rustup, curl and Python 3.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

firmware/pico-w/tools/build.sh
built=firmware/pico-w/out/rev0-pico-w.bin
wanted="$(cut -d' ' -f1 firmware/pico-w/image.sha256)"
found="$(python3 -I -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "$built")"
if [[ "$found" != "$wanted" ]]; then
  echo "The image is not the one that the app was made with: $found, and firmware/pico-w/image.sha256 has $wanted." >&2
  exit 1
fi
cp "$built" content/firmware/
echo "content/firmware/rev0-pico-w.bin is there."
