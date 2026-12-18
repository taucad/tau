#!/usr/bin/env bash
#
# Route the Wren 85 flight controller again, or write its fab files, with the Tau CLI.
#
# Usage:
#   fab/build.sh          Write fab/wren-85-fc-gerbers.zip, fab/wren-85-fc-bom.csv and
#                         fab/wren-85-fc-cpl.csv from the saved routes.
#   fab/build.sh route    Autoroute the board (about a minute), save the copper to
#                         electronics/routes.json, then write the fab files from it.
#
# Description:
#   The board exports to circuit JSON with the Tau CLI; fab/fab.mjs turns that into saved routes
#   or into the files a fab with assembly takes (Gerber and drill ZIP, BOM keyed by LCSC part
#   number, placement file). fab.mjs needs two npm libraries, installed at pinned versions into
#   a temporary directory so the example itself has no dependencies. The fab files are exports,
#   not sources: run this again after changing the board.
#
# Environment:
#   TAU   The Tau CLI to run (default: tau).
#
# Exit codes:
#   0 on success; the first failing step's status otherwise.

set -euo pipefail

project="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tau="${TAU:-tau}"
work="$(mktemp -d)"
trap 'rm -r -- "${work:?}"' EXIT

cd "$project"

npm install --silent --no-save --prefix "$work" circuit-json-to-gerber@0.0.132 jszip@3.10.1
cp fab/fab.mjs "$work/fab.mjs"

if [[ "${1:-}" == route ]]; then
  $tau export board.tsx --ext=json --output "$work/routed.json" --params='{"savedRouting":false}'
  node "$work/fab.mjs" routes "$work/routed.json" electronics/routes.json
fi

$tau export board.tsx --ext=json --output "$work/board.json" --params='{"savedRouting":true}'
node "$work/fab.mjs" fab "$work/board.json" fab
