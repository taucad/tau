#!/usr/bin/env bash
# Writes generatedSchema.usda and plugInfo.json from the names of circuits in core/src/electronics/names.rs. CI compares them.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../../../core"
cargo run --locked --release --example electronics_usd -- --write-schema
