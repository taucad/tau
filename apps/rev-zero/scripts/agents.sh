#!/usr/bin/env bash
# Proves the rules of the tree of agents (core/src/protocol/agents.rs) with Kani. These proofs take minutes where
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

mapfile -t every < <(grep -A3 '^#\[kani::proof\]' src/agents.rs | sed -n 's/^fn \([a-z0-9_]*\)().*/\1/p')
if [[ "${#every[@]}" == 0 || "${#every[@]}" != "$(grep -c '^#\[kani::proof\]' src/agents.rs)" ]]; then
  echo 'src/agents.rs has a proof this script cannot name.' >&2
  exit 1
fi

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
    [[ " ${every[*]} " == *" $name "* ]] || { echo "src/agents.rs has no proof named $name." >&2; exit 2; }
    chosen+=("$name")
  done
fi
[[ "${#chosen[@]}" != 0 ]] || { echo 'Nothing to prove in this part.'; exit 0; }

harnesses=()
for name in "${chosen[@]}"; do harnesses+=(--harness "agents::$name"); done
echo "Proving ${#chosen[@]} of ${#every[@]}: ${chosen[*]}"
cargo kani --features agents "${harnesses[@]}" --exact -j --output-format=terse -Z unstable-options --no-assertion-reach-checks
