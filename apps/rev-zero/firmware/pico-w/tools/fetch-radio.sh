#!/usr/bin/env bash
# Fetches the firmware of the radio's chip into radio/, each file from one commit, and checks every byte of it. It is not in this
# repository, because its licence is not settled (README.md, "Licences").
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p radio
cd radio
are_right() { if command -v sha256sum > /dev/null; then sha256sum -c "$1"; else shasum -a 256 -c "$1"; fi; }
are_right ../tools/radio.sha256 > /dev/null 2>&1 && exit 0
embassy=https://raw.githubusercontent.com/embassy-rs/embassy/88d43b66b800d6d5e7483214b35f866c0870f41a/cyw43-firmware
driver=https://raw.githubusercontent.com/georgerobotics/cyw43-driver/99c9c20aadf94085e4049a0317b8d6ad337693f4/firmware
for file in 43439A0.bin 43439A0_clm.bin nvram_rp2040.txt LICENSE-permissive-binary-license-1.0.txt; do
  curl -fsSL --retry 3 "$embassy/$file" -o "$file"
done
# Bluetooth firmware 0065. Embassy has 0031, which fails at the longer packets that iPads use (cyw43-driver, 7f422fe). The
# newer one is published as a C array of the same format.
curl -fsSL --retry 3 "$driver/cyw43_btfw_43439.h" | python3 -I -c '
import re, sys
body = re.search(r"cyw43_btfw_43439\[\][^{]*\{([^}]*)\}", sys.stdin.read())[1]
sys.stdout.buffer.write(bytes(int(b, 16) for b in re.findall(r"0x([0-9a-f]{2})\b", body)))' > 43439A0_btfw_0065.bin
are_right ../tools/radio.sha256
