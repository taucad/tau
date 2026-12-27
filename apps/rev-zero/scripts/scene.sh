#!/usr/bin/env bash
# Proves the core of the live scene (core/src/protocol/scene/) with Kani. These proofs take minutes where the others
# take seconds, so they are a feature of the proofs' crate that a plain `cargo kani` leaves out, and the build runs
# them only when a file they read has changed (.github/workflows/rev-zero-scene.yml).
#
#   scripts/scene.sh             every proof
#   scripts/scene.sh history     the proofs of one file of proofs/src/scene/
#
# Needs Kani 0.69. It runs without the checks of which assertions can be reached, as scripts/agents.sh does.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../core/proofs"
cargo kani --features scene --harness "scene::${1:-}" -j --output-format=terse -Z unstable-options --no-assertion-reach-checks
