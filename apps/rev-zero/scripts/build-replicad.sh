#!/usr/bin/env bash
# Prepares what core/replicad compiles against: OpenCascade as static libraries, and Replicad as one
# script. OpenCascade takes a while the first time and is then kept in core/replicad/native.
#
# Usage: scripts/build-replicad.sh <linux|device|simulator|mac>
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../core/replicad"
target="${1:-}"
version=V8_0_2
commit=83f9abe9477af36e4ca218e1468068aed052779f
work="$PWD/native"
out="$work/$target"

apple=()
case "$target" in
  linux) ;;
  device) sdk=iphoneos ;;
  simulator) sdk=iphonesimulator ;;
  mac) sdk=macosx ;;
  *) echo "usage: $0 <linux|device|simulator|mac>" >&2; exit 2 ;;
esac
if [[ "$target" != linux ]]; then
  apple=(-DCMAKE_OSX_SYSROOT="$sdk" -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=26.0)
  [[ "$target" == mac ]] || apple+=(-DCMAKE_SYSTEM_NAME=iOS)
fi
mkdir -p "$work/packages"

npm install --silent --no-save --prefix "$work/packages" --ignore-scripts \
  replicad@npm:@taulabs/replicad@1.2.1-taulabs.3 culori@4.0.2 geist@1.7.2 esbuild@0.28.1
modules="$work/packages/node_modules"
script() {
  NODE_PATH="$modules" "$modules"/@esbuild/*/bin/esbuild "$1" --bundle --minify --keep-names --format=iife \
    --platform=browser --alias:replicad="$2" --log-level=warning --outfile="$work/$3"
}
# Laid over a copy, because the package stays as it is when it is there already.
patch --quiet --output="$work/patched.js" "$modules/replicad/dist/replicad.js" js/replicad.patch
script js/host.js "$work/patched.js" replicad.js
# The same words for scripts, built by SolidGrad.
script js/solidgrad/host.js "$PWD/js/solidgrad/replicad.js" solidgrad.js
base64 < "$modules/geist/dist/fonts/geist-sans/Geist-Regular.ttf" | tr -d '\n' > "$work/font.txt"

[[ -d "$out/lib" ]] && exit 0
[[ -d "$work/source" ]] || git clone --quiet --depth 1 --branch "$version" https://github.com/Open-Cascade-SAS/OCCT.git "$work/source"
[[ "$(git -C "$work/source" rev-parse HEAD)" == "$commit" ]]
# Without the first the same call can give another shape each time. The second is only for speed. Each says so at its top.
git -C "$work/source" checkout --quiet -- . && git -C "$work/source" apply "$PWD/occt/repeatable.patch" "$PWD/occt/speed.patch"
off=(-DBUILD_MODULE_DataExchange=OFF -DBUILD_MODULE_ApplicationFramework=OFF -DBUILD_MODULE_Visualization=OFF -DBUILD_MODULE_Draw=OFF)
# `${a[@]+...}`: the shell on a Mac treats an empty list as unset.
cmake -S "$work/source" -B "$out/objects" -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_LIBRARY_TYPE=Static \
  -DINSTALL_DIR="$out" -DUSE_FREETYPE=OFF -DUSE_TK=OFF -DUSE_OPENGL=OFF -DUSE_XLIB=OFF -DBUILD_DOC_Overview=OFF \
  "${off[@]}" ${apple[@]+"${apple[@]}"} > "$out.log" 2>&1 || { tail -40 "$out.log"; exit 1; }
ninja -C "$out/objects" install >> "$out.log" 2>&1 || { grep -A5 -E "error|FAILED" "$out.log" | head -60; exit 1; }
# Writing STEP needs three more libraries. Asked for by name, they would bring the whole viewer and document
# framework, which nothing here calls. So they are built after the rest is installed, without what they refer to.
step=(TKDE TKXSBase TKDESTEP)
cmake -S "$work/source" -B "$out/objects" -DBUILD_ADDITIONAL_TOOLKITS=TKDESTEP -DCMAKE_OPTIMIZE_DEPENDENCIES=ON >> "$out.log" 2>&1 \
  || { tail -40 "$out.log"; exit 1; }
ninja -C "$out/objects" "${step[@]}" >> "$out.log" 2>&1 || { grep -A5 -E "error|FAILED" "$out.log" | head -60; exit 1; }
for name in "${step[@]}"; do
  find "$out/objects" -name "lib$name.a" -exec cp {} "$out/lib/" \;
  find "$work/source/src/DataExchange/$name" -name '*.hxx' -exec cp {} "$(dirname "$(find "$out/include" -name TopoDS_Shape.hxx)")/" \;
done
rm -rf "$out/objects"
