#!/usr/bin/env bash
# Builds the image, the same bytes in every folder, into out/rev0-pico-w.bin, and says its size and its sum.
#   tools/build.sh          the firmware
#   tools/build.sh wire     the one for the emulator, out/wire.bin
set -euo pipefail
cd "$(dirname "$0")/.."
here="$PWD" target="${CARGO_TARGET_DIR:-$PWD/target}" cargo="${CARGO_HOME:-$HOME/.cargo}"
# A panic says where in the source it was, so the names of folders would be in the image.
map=("$target=/target" "$cargo=/cargo" "$here=/src" "$(rustc --print sysroot)=/rust")
flags=()
for one in "${map[@]}"; do flags+=("--remap-path-prefix=$one"); done
printf -v list '"%s",' "${flags[@]}"
features=() name=rev0-pico-w
if [[ "${1:-}" == wire ]]; then features=(--features wire) name=wire; else tools/fetch-radio.sh; fi
cargo build --release --locked --config "target.thumbv6m-none-eabi.rustflags=[$list]" ${features[@]+"${features[@]}"}
mkdir -p out
python3 -I tools/image.py cut "$target/thumbv6m-none-eabi/release/rev-zero-pico-w" "out/$name.bin"
if grep -aqF -e "$here" -e "$cargo" -e "$target" "out/$name.bin"; then
  echo "the name of a folder is in the image" >&2
  exit 1
fi
echo "$name.bin: $(python3 -I tools/image.py sum "out/$name.bin")"
