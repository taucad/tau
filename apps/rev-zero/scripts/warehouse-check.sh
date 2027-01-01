#!/usr/bin/env bash
# Checks the parts of the app's library, content/parts: each is admitted, and each of its cases measures what was worked out by
# hand and stays inside the limits of its class (core/examples/warehouse.rs says the whole of it).
#
#   scripts/warehouse-check.sh                              every part, and the number of the library
#   scripts/warehouse-check.sh iso-4762                     one part
#   scripts/warehouse-check.sh --slower 3                   every part, on a computer that may take three times as long
#   scripts/warehouse-check.sh iso-4762 --step /tmp/step    the same, and the STEP of each case
#   scripts/warehouse-check.sh --record                     every part, and writes the number after a change
#   scripts/warehouse-check.sh --spoil                      that parts which are spoiled are refused
#   scripts/warehouse-check.sh --hardware                   writes the table of core/workshop/hardware.ts from the parts
#
# Needs a Mac or Linux. Linux needs libjavascriptcoregtk-4.1-dev, cmake and ninja. The first run builds OpenCascade, which takes
# up to 25 minutes, and later ones take seconds.
set -euo pipefail

here="$PWD"
cd "$(dirname "${BASH_SOURCE[0]}")/.."
target=linux
[[ "$(uname)" != Darwin ]] || target=mac
# CI has prepared both by now.
[[ -d "core/replicad/native/$target/lib" && -f core/replicad/native/replicad.js ]] || scripts/build-replicad.sh "$target"
# A folder or a file that is named is where the caller is.
words=()
is_path=
for word in "$@"; do
  [[ -z "$is_path" || "$word" == /* ]] || word="$here/$word"
  is_path=
  case "$word" in --step | --index | --since) is_path=1 ;; esac
  words+=("$word")
done
exec cargo run --quiet --locked --release --manifest-path core/Cargo.toml --features replicad --example warehouse -- \
  "$PWD/content/parts" ${words[@]+"${words[@]}"}
