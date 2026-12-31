#!/usr/bin/env bash
# Proves the rules of the parts warehouse (core/src/protocol/part_*.rs) with Kani. They are a feature of the proofs' crate
# that a plain `cargo kani` leaves out, so that they do not lengthen the job that proves everything else, and the build
# runs them only when a file they read has changed (.github/workflows/rev-zero-warehouse-proofs.yml).
#
#   scripts/warehouse.sh            every proof
#   scripts/warehouse.sh pin        the proofs of one file, proofs/src/part_pin.rs
#
# Needs Kani 0.69.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../core/proofs"
files=(src/part_*.rs)
[[ -z "${1:-}" ]] || files=("src/part_$1.rs")
harnesses=()
for file in "${files[@]}"; do
  [[ -f "$file" ]] || { echo "There is no core/proofs/$file." >&2; exit 2; }
  # With the colons, or it also takes the proofs of other files that have the word in their name.
  harnesses+=(--harness "$(basename "$file" .rs)::")
done
cargo kani --features warehouse "${harnesses[@]}" -j --output-format=terse
