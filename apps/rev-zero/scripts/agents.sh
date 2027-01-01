#!/usr/bin/env bash
# Proves the rules of the tree of agents (core/src/protocol/agents.rs), of its clock (due.rs) and of the kernel's lane
# (lane.rs) with Kani. These proofs take minutes where
# the others take seconds, so they are a feature of the proofs' crate that a plain `cargo kani` leaves out, and the
# build runs them only when a file they read has changed (.github/workflows/rev-zero-agents.yml).
#
#   scripts/agents.sh            every proof
#   scripts/agents.sh 2 3        the second of three parts, for runners side by side
#   scripts/agents.sh a_reply    the proofs that are named
#
# Needs Kani 0.69. It runs without the checks of which assertions can be reached, which cost about as much again:
# that each proof can fail is shown by the deliberate mistakes in the design's record instead.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../core/proofs"

every=()
for family in agents due lane; do
  mapfile -t found < <(grep -A3 '^#\[kani::proof\]' "src/$family.rs" | sed -n "s/^fn \([a-z0-9_]*\)().*/$family::\1/p")
  if [[ "${#found[@]}" == 0 || "${#found[@]}" != "$(grep -c '^#\[kani::proof\]' "src/$family.rs")" ]]; then
    echo "src/$family.rs has a proof this script cannot name." >&2
    exit 1
  fi
  every+=("${found[@]}")
done

chosen=()
if [[ "$#" == 0 ]]; then
  chosen=("${every[@]}")
elif [[ "$#" == 2 && "$1" =~ ^[0-9]+$ && "$2" =~ ^[0-9]+$ && "$1" -ge 1 && "$1" -le "$2" ]]; then
  # Dealt out like cards, so that every proof is in exactly one part, also one that is added later.
  for index in "${!every[@]}"; do
    if ((index % $2 == $1 - 1)); then chosen+=("${every[$index]}"); fi
  done
else
  for name in "$@"; do
    known=()
    for proof in "${every[@]}"; do if [[ "${proof#*::}" == "$name" ]]; then known+=("$proof"); fi; done
    [[ "${#known[@]}" != 0 ]] || { echo "There is no proof named $name." >&2; exit 2; }
    chosen+=("${known[@]}")
  done
fi
[[ "${#chosen[@]}" != 0 ]] || { echo 'Nothing to prove in this part.'; exit 0; }

harnesses=()
for name in "${chosen[@]}"; do harnesses+=(--harness "$name"); done
echo "Proving ${#chosen[@]} of ${#every[@]}: ${chosen[*]}"
cargo kani --features agents "${harnesses[@]}" --exact -j --output-format=terse -Z unstable-options --no-assertion-reach-checks
