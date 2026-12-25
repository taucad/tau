#!/usr/bin/env bash
# Compiles core/ for iPhone and the simulator, and writes the Swift package the app links
# and the list of licences it shows. The first time it also builds OpenCascade, which takes a while.
#
# KERNELS= (empty) leaves Replicad and OpenCascade out (charter D24).
#
# Usage: scripts/build-core.sh [device|simulator|all]   (default: all)
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
which="${1:-all}"
case "$which" in
  device) targets=(aarch64-apple-ios) ;;
  simulator) targets=(aarch64-apple-ios-sim) ;;
  all) targets=(aarch64-apple-ios aarch64-apple-ios-sim) ;;
  *) echo "usage: $0 [device|simulator|all]" >&2; exit 2 ;;
esac

kernels="${KERNELS-replicad}"
scripts/licences.sh "$kernels"

place() { case "$1" in *-sim) echo simulator ;; *) echo device ;; esac; }

package=Packages/RevZeroCore
generated="$(mktemp -d)"
trap 'rm -rf "$generated"' EXIT
export IPHONEOS_DEPLOYMENT_TARGET=26.0

rustup target add "${targets[@]}"
for target in "${targets[@]}"; do
  [[ -z "$kernels" ]] || scripts/build-replicad.sh "$(place "$target")"
  cargo build --locked --release --lib --manifest-path core/Cargo.toml --target "$target" --features "$kernels"
done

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
  if [[ -n "$kernels" ]]; then
    # One file for Xcode. The linker leaves out whatever nothing calls.
    mkdir -p "$generated/$target"
    xcrun libtool -static -no_warning_for_no_symbols -o "$generated/$target/librev_zero_core.a" \
      "$library" "core/replicad/native/$(place "$target")"/lib/*.a
    library="$generated/$target/librev_zero_core.a"
  fi
  arguments+=(-library "$library" -headers "$generated/headers")
done
rm -rf "$package/RevZeroCoreFFI.xcframework"
xcodebuild -create-xcframework "${arguments[@]}" -output "$package/RevZeroCoreFFI.xcframework"
