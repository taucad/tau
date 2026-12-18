#!/usr/bin/env bash
#
# Build Betaflight for the Wren 85 flight controller.
#
# Usage:
#   firmware/build.sh [checkout directory]
#
# Description:
#   Clones Betaflight at the release this config was built against (default directory:
#   ~/.cache/wren-85/betaflight, outside the project), copies
#   firmware/betaflight/config.h in as the WREN85 config, installs Betaflight's ARM toolchain
#   and builds the hex. Flash the hex with Betaflight Configurator over USB in DFU mode: hold
#   the BOOT button (SW1) while plugging the board in. BUILD.md walks through it.
#
# Environment:
#   BETAFLIGHT_REF  The Betaflight tag to build (default: 2026.12.1).
#
# Exit codes:
#   0 on success; the first failing step's status otherwise.

set -euo pipefail

firmware="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ref="${BETAFLIGHT_REF:-2026.12.1}"
checkout="${1:-${XDG_CACHE_HOME:-$HOME/.cache}/wren-85/betaflight}"

if [[ ! -d "$checkout/.git" ]]; then
  git clone --depth 1 --branch "$ref" https://github.com/betaflight/betaflight.git "$checkout"
fi

cd "$checkout"
make arm_sdk_install
make configs
mkdir -p src/config/configs/WREN85
cp "$firmware/betaflight/config.h" src/config/configs/WREN85/config.h
make CONFIG=WREN85 hex

echo "Built: $(ls "$checkout"/obj/betaflight_*_STM32F411_WREN85.hex)"
