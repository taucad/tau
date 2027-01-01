#!/usr/bin/env bash
# Writes content/parts/library.json, the index of the parts that the app comes with. It has the number of
# content/parts/number. The file is not checked in, and scripts/build-core.sh writes it with every build of the core.
#
# Usage: scripts/warehouse-index.sh
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
parts="$PWD/content/parts"
# For the computer that builds, whatever the app is for. Nobody debugs this one.
export CARGO_PROFILE_DEV_DEBUG=0
cargo run --locked --quiet --manifest-path core/Cargo.toml --example warehouse_index -- "$parts" "$parts/library.json"
