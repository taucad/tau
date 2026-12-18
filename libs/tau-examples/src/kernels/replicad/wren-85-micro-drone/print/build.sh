#!/usr/bin/env bash
#
# Export the two printed Wren 85 parts as 3MF and STL, laid out for the build plate.
#
# Usage:
#   print/build.sh
#
# Description:
#   Writes print/wren-85-frame.{3mf,stl} and print/wren-85-canopy.{3mf,stl}. The frame is
#   exported with its print aids (four twist-off posts under the motor sleeves) and upside
#   down, seam face on the plate; the canopy prints seam face down as modelled. Both sit at
#   Z = 0 and need no slicer supports. BUILD.md lists the print settings. The files are exports,
#   not sources: run this again after changing a part.
#
# Environment:
#   TAU  The Tau CLI to run (default: tau).
#
# Exit codes:
#   0 on success; the first failing export's status otherwise.

set -euo pipefail

project="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tau="${TAU:-tau}"
mesh='{"tessellation":"high"}'

cd "$project"

for ext in 3mf stl; do
  $tau export parts/frame.ts --ext="$ext" --output "print/wren-85-frame.$ext" --params='{"printAids":true}' --exportOptions="$mesh"
  $tau export parts/canopy.ts --ext="$ext" --output "print/wren-85-canopy.$ext" --exportOptions="$mesh"
done
