#!/usr/bin/env bash
# Builds OpenCascade and the trial.
#
# Usage: trials/replicad/build.sh <linux|device|simulator>
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
target="$1"
version=V8_0_2
commit=83f9abe9477af36e4ca218e1468068aed052779f
work="$PWD/build"
out="$work/$target"
mkdir -p "$work"

apple=()
case "$target" in
  linux) flags=(); engine=($(pkg-config --cflags --libs javascriptcoregtk-4.1) -lpthread -ldl -Wl,--gc-sections) ;;
  device) sdk=iphoneos; triple=arm64-apple-ios26.0 ;;
  simulator) sdk=iphonesimulator; triple=arm64-apple-ios26.0-simulator ;;
  *) echo "usage: $0 <linux|device|simulator>" >&2; exit 2 ;;
esac
if [[ "$target" != linux ]]; then
  root="$(xcrun --sdk "$sdk" --show-sdk-path)"
  apple=(-DCMAKE_SYSTEM_NAME=iOS -DCMAKE_OSX_SYSROOT="$sdk" -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=26.0)
  flags=(-target "$triple" -isysroot "$root")
  engine=(-framework JavaScriptCore -framework Foundation -Wl,-dead_strip)
fi

if [[ ! -d "$out/lib" ]]; then
  [[ -d "$work/source" ]] || git clone --quiet --depth 1 --branch "$version" https://github.com/Open-Cascade-SAS/OCCT.git "$work/source"
  [[ "$(git -C "$work/source" rev-parse HEAD)" == "$commit" ]]
  off=(-DBUILD_MODULE_DataExchange=OFF -DBUILD_MODULE_ApplicationFramework=OFF -DBUILD_MODULE_Visualization=OFF -DBUILD_MODULE_Draw=OFF)
  # `${a[@]+...}`: the shell on a Mac treats an empty list as unset.
  cmake -S "$work/source" -B "$out/objects" -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_LIBRARY_TYPE=Static \
    -DINSTALL_DIR="$out" -DUSE_FREETYPE=OFF -DUSE_TK=OFF -DUSE_OPENGL=OFF -DUSE_XLIB=OFF -DBUILD_DOC_Overview=OFF \
    "${off[@]}" ${apple[@]+"${apple[@]}"} > "$out.log" 2>&1 || { tail -40 "$out.log"; exit 1; }
  ninja -C "$out/objects" install >> "$out.log" 2>&1 || { grep -A5 -E "error|FAILED" "$out.log" | head -60; exit 1; }
  rm -rf "$out/objects"
fi

headers="$(dirname "$(find "$out/include/" -name TopoDS_Shape.hxx | head -1)")"
libraries=("$out"/lib/*.a)
[[ "$target" == linux ]] && libraries=(-Wl,--start-group "${libraries[@]}" -Wl,--end-group)
clang++ -std=c++20 -O2 ${flags[@]+"${flags[@]}"} -isystem "$headers" trial.cpp "${libraries[@]}" "${engine[@]}" -o "$out/trial"
strip "$out/trial"
ls -l "$out/trial"
