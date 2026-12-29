#!/usr/bin/env bash
# Checks the theorems that need the real numbers in this folder, with Mathlib's own prebuilt files: nothing of Mathlib is
# built here. It takes about 500 MB of download and 8 GB of disk, so it is no part of scripts/specs.sh, and no check of
# the app waits for it (docs/policy/formal-verification-policy.md, rule 9).
#
#   mathlib/check.sh
#
# Needs Node 24, jq, zstd and Linux or a Mac with Apple silicon.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
lock=../../tools/formal/toolchain.lock
version="$(jq -r .lean.version "$lock")"
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) asset=linux-x64 ;;
  Darwin-arm64) asset=darwin-arm64 ;;
  *) echo "No pinned Lean for $(uname -s) $(uname -m)." >&2; exit 2 ;;
esac

# Tau's own setup keeps only what checks a file. This needs Lake as well, so the same pinned archive is unpacked whole.
home="$(cd ../.. && pwd)/node_modules/.cache/formal/lean-$version-whole"
if [[ ! -x "$home/bin/lake" ]]; then
  parts="$(mktemp -d)"
  trap 'rm -rf "$parts"' EXIT
  curl -sSfL --retry 3 -o "$parts/lean.tar.zst" "$(jq -r ".lean.assets[\"$asset\"].url" "$lock")"
  wanted="$(jq -r ".lean.assets[\"$asset\"].sha256" "$lock")"
  found="$(openssl dgst -sha256 -r "$parts/lean.tar.zst" | cut -d' ' -f1)"
  [[ "$wanted" == "$found" ]] || { echo "Lean's archive is $found, the lock pins $wanted." >&2; exit 1; }
  mkdir -p "$parts/lean" "$(dirname "$home")"
  zstd -dc "$parts/lean.tar.zst" | tar -xf - -C "$parts/lean" --strip-components 1
  rm -rf "$home"
  mv "$parts/lean" "$home"
fi
export PATH="$home/bin:$PATH"

cd mathlib
[[ "$(cat lean-toolchain)" == "leanprover/lean4:v$version" ]] || { echo "lean-toolchain differs from the lock." >&2; exit 1; }
lake exe cache get
# The files are checked anew each time, so that what they print can be read.
rm -rf .lake/build
lake build | tee .lake/build.log
node audit.ts .lake/build.log
