#!/usr/bin/env bash
# Prepares what core/physics compiles against: MuJoCo as static libraries, without its windows, drawing and plugins.
# It takes a few minutes the first time, and after a change here or in core/physics/mujoco. It is kept in core/physics/native.
#
# Usage: scripts/build-physics.sh <linux|device|simulator|mac>
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../core/physics"
target="${1:-}"
version=4.2.0
commit=de0e1b204e988a2a014e24dcf17883f272fc119c
work="$PWD/native"
out="$work/$target"

apple=()
case "$target" in
  linux) ;;
  mac) sdk=macosx ;;
  device) sdk=iphoneos ;;
  simulator) sdk=iphonesimulator ;;
  *) echo "usage: $0 <linux|device|simulator|mac>" >&2; exit 2 ;;
esac
if [[ "$target" != linux ]]; then
  # A bundle would need a place to be installed to, which Qhull's own tools do not name.
  apple=(-DCMAKE_OSX_SYSROOT="$sdk" -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=26.0
    -DCMAKE_MACOSX_BUNDLE=OFF -DMUJOCO_ENABLE_AVX=OFF -DMUJOCO_ENABLE_AVX_INTRINSICS=OFF)
  [[ "$target" == mac ]] || apple+=(-DCMAKE_SYSTEM_NAME=iOS)
fi
# Whatever this script or a patch changes needs another build.
made="$(cat "../../scripts/build-physics.sh" mujoco/*.patch | openssl dgst -sha256 -r | cut -d' ' -f1)"
[[ -d "$out/lib" && "$(cat "$out/made" 2>/dev/null)" == "$made" ]] && exit 0
mkdir -p "$work"
[[ -d "$work/source" ]] || git clone --quiet --depth 1 --branch "$version" https://github.com/google-deepmind/mujoco.git "$work/source"
[[ "$(git -C "$work/source" rev-parse HEAD)" == "$commit" ]]
git -C "$work/source" checkout --quiet -- . && git -C "$work/source" apply "$PWD/mujoco/static.patch" "$PWD/mujoco/yield.patch"

rm -rf "$out"
mkdir -p "$out"
# Code left for the linker to finish could only be linked by the very compiler that made it.
off=(-DMUJOCO_BUILD_EXAMPLES=OFF -DMUJOCO_BUILD_SIMULATE=OFF -DMUJOCO_BUILD_TESTS=OFF -DMUJOCO_TEST_PYTHON_UTIL=OFF
  -DMUJOCO_ENABLE_LTO=OFF -DCMAKE_INTERPROCEDURAL_OPTIMIZATION=OFF)
# `${a[@]+...}`: the shell on a Mac treats an empty list as unset.
cmake -S "$work/source" -B "$out/objects" -G Ninja -DCMAKE_BUILD_TYPE=Release "${off[@]}" ${apple[@]+"${apple[@]}"} \
  > "$out.log" 2>&1 || { tail -40 "$out.log"; exit 1; }
ninja -C "$out/objects" mujoco ccd lodepng qhullstatic_r tinyobjloader tinyxml2 miniz >> "$out.log" 2>&1 \
  || { grep -A8 -E "error|FAILED" "$out.log" | head -80; exit 1; }
mkdir -p "$out/ready"
find "$out/objects" -name '*.a' -exec cp {} "$out/ready/" \;
cp -R "$work/source/include" "$out/include"
rm -rf "$out/objects"
mv "$out/ready" "$out/lib"
# Last, because its presence says that all went well.
echo "$made" > "$out/made"
