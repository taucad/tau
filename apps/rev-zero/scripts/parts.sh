#!/usr/bin/env bash
# For CI. Which parts of scripts/screens.sh a pull request's run takes, each on a Mac of its own.
#
# Usage: scripts/parts.sh <true for a draft> <title> < description     writes `parts` and `views`
#
# A pull request that can be merged takes every part, whatever its description says. A draft cannot be merged, and takes
# what one line of its description names: views as in scripts/screens.sh, on one Mac in light, dark and large text, and
# whole parts. Without such a line it takes none.
#
#   Photographs: composer threads-draft room
set -euo pipefail

draft="$1" title="$2"
all=(
  phone-{1..6}-of-6 dark-{1..4}-of-4 text-{1..4}-of-4 ipad-{1..4}-of-4
  room work long
)
views=()
if [[ "$draft" == true ]]; then
  # Anyone can write a description, so nothing but names is left of it.
  line="$(tr -d '\r' | grep -iE '^Photographs:' | head -1 | cut -d: -f2- | tr -c 'a-z0-9-' ' ')" || true
  parts=()
  for name in $line; do
    if [[ " ${all[*]} " == *" $name "* ]]; then parts+=("$name"); else views+=("$name"); fi
  done
  [[ ${#views[@]} == 0 ]] || parts+=(named)
else
  parts=("${all[@]}")
  # The pictures for the App Store are wanted now and then.
  [[ "$title" != *'store pictures'* ]] || parts+=(store)
fi
printf '%s\n' "parts=$(jq -cn '$ARGS.positional | unique' --args -- "${parts[@]}")" "views=${views[*]}" | tee -a "${GITHUB_OUTPUT:-/dev/null}"
