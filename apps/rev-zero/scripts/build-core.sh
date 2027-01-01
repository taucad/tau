#!/usr/bin/env bash
# Compiles core/ for iPhone, the simulator and the Mac, and writes the Swift package the app links
# and the list of licences it shows. The first time it also builds MuJoCo and OpenCascade, which takes a while.
#
# KERNELS= (empty) leaves Replicad and OpenCascade out (charter D24). Circuits written as scripts are in every build (D970).
#
# Usage: scripts/build-core.sh [device|simulator|mac|all]   (default: all)
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
which="${1:-all}"
case "$which" in
  device) targets=(aarch64-apple-ios) ;;
  simulator) targets=(aarch64-apple-ios-sim) ;;
  mac) targets=(aarch64-apple-darwin) ;;
  all) targets=(aarch64-apple-ios aarch64-apple-ios-sim aarch64-apple-darwin) ;;
  *) echo "usage: $0 [device|simulator|mac|all]" >&2; exit 2 ;;
esac

kernels="${KERNELS-replicad}"
scripts/licences.sh "$kernels"
scripts/warehouse-index.sh

place() { case "$1" in *-sim) echo simulator ;; *-darwin) echo mac ;; *) echo device ;; esac; }

package=Packages/RevZeroCore
generated="$(mktemp -d)"
trap 'rm -rf "$generated"' EXIT
export IPHONEOS_DEPLOYMENT_TARGET=26.0 MACOSX_DEPLOYMENT_TARGET=26.0

# Cargo goes by a file's time, and a fresh checkout gives every file a new one. So when the kernel's files are the
# ones that were compiled last time, they get back an old time, and its C++ is not compiled again.
kernel_files() { find core/replicad \( -path core/replicad/native/\* -not -name replicad.js -not -name font.txt \) -prune -o -type f -print | sort; }
sums=core/target/kernel-files.sum
settle() {
  [[ -f "$sums" ]] && kernel_files | tr '\n' '\0' | xargs -0 shasum -a 256 | cmp -s - "$sums" || return 0
  echo 'The kernel is as it was compiled last time'
  find core/replicad -path 'core/replicad/native/*' -not -name replicad.js -not -name font.txt -prune -o -exec touch -t 202001010000 {} +
}

rustup target add "${targets[@]}"
for target in "${targets[@]}"; do
  [[ -z "$kernels" ]] || { scripts/build-replicad.sh "$(place "$target")" && settle; }
  scripts/build-physics.sh "$(place "$target")"
  # Optimising across all crates at once takes minutes after every change. Only a phone needs it.
  if [[ "$target" == *-sim ]]; then export CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16; fi
  cargo build --locked --release --lib --manifest-path core/Cargo.toml --target "$target" --features "physics,scripts,$kernels"
done

[[ -z "$kernels" ]] || kernel_files | tr '\n' '\0' | xargs -0 shasum -a 256 > "$sums"

first="core/target/${targets[0]}/release/librev_zero_core.a"
# The generator reads the crate's metadata from where it runs.
library="$PWD/$first"
(cd core && cargo run --locked --quiet --manifest-path bindgen/Cargo.toml -- \
  generate --language swift --no-format --out-dir "$generated" "$library")

mkdir -p "$generated/headers"
mv "$generated/rev_zero_coreFFI.h" "$generated/headers/"
mv "$generated/rev_zero_coreFFI.modulemap" "$generated/headers/module.modulemap"
mv "$generated/rev_zero_core.swift" "$package/Sources/RevZeroCore/"

arguments=()
for target in "${targets[@]}"; do
  library="core/target/$target/release/librev_zero_core.a"
  native=("core/physics/native/$(place "$target")"/lib/*.a)
  [[ -z "$kernels" ]] || native+=("core/replicad/native/$(place "$target")"/lib/*.a)
  # One file for Xcode. The linker leaves out whatever nothing calls.
  mkdir -p "$generated/$target"
  xcrun libtool -static -no_warning_for_no_symbols -o "$generated/$target/librev_zero_core.a" "$library" "${native[@]}"
  library="$generated/$target/librev_zero_core.a"
  arguments+=(-library "$library" -headers "$generated/headers")
done
rm -rf "$package/RevZeroCoreFFI.xcframework"
xcodebuild -create-xcframework "${arguments[@]}" -output "$package/RevZeroCoreFFI.xcframework"
