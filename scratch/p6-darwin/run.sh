#!/usr/bin/env bash
# P6 Darwin leg: the C6 harness (Brain collect/c6-baselines/scripts, with a TAU_ROOT path and tier-span capture),
# interleaving the C6 baseline tree (before) and main (after) per repetition. Measurement only; this branch never merges.
# Usage: run.sh <before-tree> <after-tree> <out-dir>
set -uo pipefail
BEFORE=$(cd "$1" && pwd); AFTER=$(cd "$2" && pwd); mkdir -p "$3"; OUT=$(cd "$3" && pwd)
HERE=$(cd "$(dirname "$0")" && pwd)
plan=(
  'rover-wheel memory serial edits 0'
  'rover-wheel memory serial edits 1'
  'rover-wheel memory auto edits 0'
  'rover-wheel off serial edits 0'
  'lead-screw-stage memory serial edits 0'
  'lead-screw-stage memory serial edits 1'
  'lead-screw-stage memory serial edits 2'
)
for line in "${plan[@]}"; do
  read -r fixture arm wasm scenario rep <<<"$line"
  order=(before after); ((rep % 2)) && order=(after before)
  for side in "${order[@]}"; do
    tree=$BEFORE; [[ $side == after ]] && tree=$AFTER
    run="$OUT/.run-$side"; mkdir -p "$run" "$OUT/$side"
    cp "$HERE/c6-arm.mts" "$HERE/fixtures.mts" "$run/"
    ln -sfn "$tree/apps/runtime-e2e/node_modules" "$run/node_modules"
    label="$fixture-$arm-$wasm-$scenario-r$rep"
    echo "$(date -u +%FT%TZ) start $side $label" >&2
    (cd "$run" && TAU_ROOT="$tree" node --import "file://$tree/node_modules/@oxc-node/core/register.mjs" c6-arm.mts \
      --fixture "$fixture" --arm "$arm" --wasm "$wasm" --scenario "$scenario" --rep "$rep" \
      --out "$OUT/$side/$label.json" 2>>"$OUT/$side/$label.log") || echo "FAILED $side $label" >&2
  done
done
echo "$(date -u +%FT%TZ) done" >&2
