#!/usr/bin/env bash
# Prepares what core/mfem compiles against: MFEM as a static library, on one processor and with no other library.
# It takes a few minutes the first time and is then kept in core/mfem/native.
#
# Usage: scripts/build-mfem.sh <linux|device|simulator>
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../core/mfem"
target="${1:-}"
version=v4.10
commit=d964264cdb9a13e94a201b6c236c7721e0c8765f
work="$PWD/native"
out="$work/$target"

apple=()
case "$target" in
  linux) ;;
  device) sdk=iphoneos ;;
  simulator) sdk=iphonesimulator ;;
  *) echo "usage: $0 <linux|device|simulator>" >&2; exit 2 ;;
esac
if [[ "$target" != linux ]]; then
  # MFEM asks for the processor by name, and its small tools are not to be bundles, which would need a place to go.
  apple=(-DCMAKE_SYSTEM_NAME=iOS -DCMAKE_SYSTEM_PROCESSOR=arm64 -DCMAKE_MACOSX_BUNDLE=OFF -DCMAKE_OSX_SYSROOT="$sdk" -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=26.0)
fi
[[ -d "$out/lib" ]] && exit 0
mkdir -p "$work"
[[ -d "$work/source" ]] || git clone --quiet --depth 1 --branch "$version" https://github.com/mfem/mfem.git "$work/source"
[[ "$(git -C "$work/source" rev-parse HEAD)" == "$commit" ]]

rm -rf "$out"
mkdir -p "$out"
# MFEM ends the program on a mistake. With exceptions it throws, and whoever calls it can catch that.
# Sections let the linker leave out what nothing calls.
cmake -S "$work/source" -B "$out/objects" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$out/ready" \
  -DCMAKE_CXX_FLAGS="-ffunction-sections -fdata-sections" -DCMAKE_CXX_FLAGS_RELEASE="${OPTIMISE:--O3} -DNDEBUG" \
  -DMFEM_USE_EXCEPTIONS=ON -DMFEM_THREAD_SAFE=ON -DMFEM_ENABLE_TESTING=OFF -DMFEM_ENABLE_EXAMPLES=OFF \
  -DMFEM_ENABLE_MINIAPPS=OFF ${apple[@]+"${apple[@]}"} > "$out.log" 2>&1 || { tail -40 "$out.log"; exit 1; }
ninja -C "$out/objects" install >> "$out.log" 2>&1 || { grep -A8 -E "error|FAILED" "$out.log" | head -80; exit 1; }
rm -rf "$out/objects"
mv "$out/ready/include" "$out/include"
# Last, because its presence says that all went well.
mv "$out/ready/lib" "$out/lib"
