#!/usr/bin/env bash
# Proves the rules of the parts warehouse (core/src/protocol/part_*.rs) with Kani. They are a feature of the proofs' crate
# that a plain `cargo kani` leaves out, so that they do not lengthen the job that proves everything else, and the build
# runs them only when a file they read has changed (.github/workflows/rev-zero-warehouse.yml).
#
#   scripts/warehouse.sh            every proof
#   scripts/warehouse.sh pin lock   the proofs of some files, proofs/src/part_pin.rs and part_lock.rs
#
# The build runs the files in groups side by side. One that stands in no group fails here.
#
# Needs Kani 0.69.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../core/proofs"
files=(src/part_*.rs)
groups="$(sed -n 's/^ *files: \[\(.*\)\]$/\1/p' ../../../../.github/workflows/rev-zero-warehouse.yml | tr -d ',')"
for file in "${files[@]}"; do
  name="${file#src/part_}"
  [[ " $groups " == *" ${name%.rs} "* ]] || { echo "core/proofs/$file is in no group of rev-zero-warehouse.yml." >&2; exit 2; }
done
if [[ $# != 0 ]]; then files=("${@/#/src/part_}"); files=("${files[@]/%/.rs}"); fi
harnesses=()
for file in "${files[@]}"; do
  [[ -f "$file" ]] || { echo "There is no core/proofs/$file." >&2; exit 2; }
  # With the colons, or it also takes the proofs of other files that have the word in their name.
  harnesses+=(--harness "$(basename "$file" .rs)::")
done
cargo kani --features warehouse "${harnesses[@]}" -j --output-format=terse
