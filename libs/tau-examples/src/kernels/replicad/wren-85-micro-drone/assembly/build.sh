#!/usr/bin/env bash
#
# Export every Wren 85 part to USDC beside wren-85.usda, with the Tau CLI.
#
# Usage:
#   assembly/build.sh
#
# Description:
#   wren-85.usda and wren-85-open.usda reference the part files this script writes. Each
#   mechanical part is its own Replicad entry under parts/, built in the airframe's frame or
#   about its own axis; the flight controller is the tscircuit board in board.tsx. The parts
#   are exports, not sources: run this again after changing a part.
#
# Environment:
#   TAU          The Tau CLI to run (default: tau).
#   TESSELLATION Mesh quality preset for the Replicad parts: low, medium, high or
#                extra-high (default: medium).
#
# Exit codes:
#   0 on success; the first failing export's status otherwise.

set -euo pipefail

project="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tau="${TAU:-tau}"
mesh="{\"tessellation\":\"${TESSELLATION:-medium}\"}"

cd "$project"

part() {
  # ponytail: not "${3:-{\}}", which macOS bash 3.2 expands to a backslashed brace.
  local entry="$1" name="$2" params='{}'
  [[ $# -ge 3 ]] && params="$3"
  "$tau" export "$entry" --ext=usdc --output "assembly/$name.usdc" --params="$params" --exportOptions="$mesh"
}

part parts/frame.ts frame
part parts/canopy.ts canopy
part parts/motor.ts motor
part parts/propeller.ts propeller-cw '{"rotation":"CW"}'
part parts/propeller.ts propeller-ccw '{"rotation":"CCW"}'
part parts/battery.ts battery
part parts/screw.ts screw

# The board takes no mesh option: its geometry comes from the circuit, not from a tessellator.
"$tau" export board.tsx --ext=usdc --output assembly/flight-controller.usdc
