#!/usr/bin/env bash
#
# Render the Wren 85 homepage masters from the drone project with the Tau CLI.
#
# Usage:
#   apps/www/scripts/render-drone-masters.sh <masters directory>
#
# Description:
#   Exports every part of the Wren 85 example to USDC (the example's assembly/build.sh), then renders the open
#   assembly from the nose and from the tail and the closed assembly from the nose, light and dark, at 2400 x 1500,
#   as WebP into the masters directory. Point WWW_DRONE_MASTERS at that directory and run optimize-assets.ts to
#   derive the homepage families. The PCB and schematic masters are the tscircuit kernel's own views and are not
#   made here. Run it again whenever a part of the drone changes.
#
# Environment:
#   TAU  The Tau CLI to run (default: the workspace CLI through tsx).
#
# Exit codes:
#   0 on success; the first failing export's status otherwise.
#
# The CLI renders with nanoraster on a Vulkan, Metal or DX12 adapter; on a headless Linux box install Mesa's
# lavapipe (mesa-vulkan-drivers).

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
project="$REPO_ROOT/libs/tau-examples/src/kernels/replicad/wren-85-micro-drone"
out="${1:?Usage: render-drone-masters.sh <masters directory>}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"

if [[ -z "${TAU:-}" ]]; then
  shim="$(mktemp)"
  trap 'rm -f -- "${shim:?}"' EXIT
  printf '#!/usr/bin/env bash\nexec node --import tsx %q "$@"\n' "$REPO_ROOT/packages/cli/src/bin.ts" > "$shim"
  chmod +x "$shim"
  TAU="$shim"
fi

TAU="$TAU" TESSELLATION=high "$project/assembly/build.sh"

# The homepage's light and dark grounds, top to bottom.
light='{"kind":"linear","angle":180,"stops":[{"offset":0,"color":"#FEFEFE"},{"offset":0.45,"color":"#FCFCFD"},{"offset":1,"color":"#E8EAEE"}]}'
dark='{"kind":"linear","angle":180,"stops":[{"offset":0,"color":"#181E23"},{"offset":1,"color":"#0B0D11"}]}'

render() {
  local name="$1" stage="$2" direction="$3" theme background
  for theme in light dark; do
    if [[ "$theme" == light ]]; then background="$light"; else background="$dark"; fi
    "$TAU" export "$project/assembly/$stage" --ext=webp --output "$out/wren-85-$name-$theme.webp" \
      --exportOptions="{\"width\":2400,\"height\":1500,\"quality\":1,\"background\":$background,\"camera\":{\"framing\":\"fit\",\"direction\":[$direction],\"margin\":0.07,\"projection\":{\"kind\":\"perspective\",\"verticalFieldOfView\":30}}}"
  done
}

# The nose is +X in the airframe; the battery lead leaves at the tail.
render open-nose wren-85-open.usda '0.55,-0.55,0.63'
render open-tail wren-85-open.usda '-0.55,0.55,0.63'
render closed-nose wren-85.usda '0.55,-0.55,0.63'
