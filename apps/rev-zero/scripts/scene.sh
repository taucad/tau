#!/usr/bin/env bash
# Proves the core of the live scene (core/src/protocol/scene/) with Kani. These proofs take minutes where the others
# take seconds, so they are a feature of the proofs' crate that a plain `cargo kani` leaves out, and the build runs
# them only when a file they read has changed (.github/workflows/rev-zero-scene.yml).
#
#   scripts/scene.sh             every proof
#   scripts/scene.sh history     the proofs of one file of proofs/src/scene/
#   scripts/scene.sh reach       the owner's second step alone, through every state of the scenes in proofs/reach/
#
# The second step is lists in lists, which Kani does not get through, so a program takes it through every state that a
# small scene can reach. That takes about a minute.
#
# Needs Kani 0.69. It runs without the checks of which assertions can be reached, as scripts/agents.sh does.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../core/proofs"
if [[ "${1:-reach}" == reach ]]; then
  (cd reach && cargo run --release --locked --quiet)
fi
[[ "${1:-}" == reach ]] && exit
cargo kani --features scene --harness "scene::${1:-}" -j --output-format=terse -Z unstable-options --no-assertion-reach-checks
