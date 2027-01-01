#!/usr/bin/env bash
# Proves the rules of circuits, of what is wired and of the link to a board with Kani. They take minutes where the others
# take seconds, so they are a feature of the proofs' crate that a plain `cargo kani` leaves out, and the build runs them
# only when a file they read has changed (.github/workflows/rev-zero-circuits.yml).
#
#   scripts/circuits.sh                every proof
#   scripts/circuits.sh wiring_rules   the proofs of one file: bench_link, bench_rule, circuit, circuit_script, circuit_study, circuit_tests,
#                                  driven, electronics_usd, faults, inrush, library, pin_current, wiring, wiring_rules
#
# Needs Kani 0.69.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../core/proofs"
files=("$@")
((${#files[@]})) || files=(bench_link bench_rule circuit circuit_script circuit_study circuit_tests driven electronics_usd faults inrush library pin_current wiring wiring_rules)
cargo kani --features circuits "${files[@]/#/--harness=}" -j --output-format=terse
