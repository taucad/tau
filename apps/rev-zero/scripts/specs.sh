#!/usr/bin/env bash
# Checks every TLA+ specification and Lean proof of the app with Tau's own runner (tools/formal), which pins the
# tools and compares each run with the verdict its expected.json records.
#
#   scripts/specs.sh         everything, with TLC and Lean, the judges
#   scripts/specs.sh fast    every model with tlx, a much faster checker, in seconds (tools/formal/src/fast.ts)
#   scripts/specs.sh quick   the small models and every Lean proof
#   scripts/specs.sh wide    the larger models, in minutes
#
# Needs Node 24, Python 3, Java 21 or later except for `fast`, and no install of the repository. A new specification needs no
# line here: give it a folder under specs/ with an expected.json. One that nothing would check fails, and so does a
# configuration that differs from what its folder's configs/generate.py writes.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
part="${1:-all}"
[[ "$part" =~ ^(all|fast|quick|wide)$ ]] || { echo "usage: scripts/specs.sh [fast|quick|wide]" >&2; exit 2; }

failed=0
unchecked() {
  printf '%s: %s\n' "$1" "$2"
  failed=1
}

# What the runner would pass over in silence. Its own check reports a configuration without a verdict.
while IFS= read -r file; do
  folder="$(dirname "$file")"
  expected="$folder/expected.json"
  if [[ "$file" != ./specs/* || ! -f "$expected" ]]; then
    unchecked "$file" 'belongs in a folder under specs/ with an expected.json.'
  elif [[ "$file" == *.tla ]]; then
    jq -e 'has("lean") | not' "$expected" > /dev/null || unchecked "$file" 'shares its folder with Lean proofs, so it is not run.'
    jq -e '[.configs, .apalache, .logs, .graphs] | map(length) | add > 0' "$expected" > /dev/null \
      || unchecked "$file" 'has no run in expected.json.'
  else
    jq -e --arg name "$(basename "$file" .lean)" '.lean | (.modules | index($name)) or .oracle == $name + ".lean"' \
      "$expected" > /dev/null || unchecked "$file" 'is not listed in expected.json.'
  fi
# What needs Mathlib is in mathlib/ and has a check of its own, mathlib/check.sh.
done < <(find . \( -name target -o -name node_modules -o -name build -o -path ./mathlib \) -prune -o \( -name '*.tla' -o -name '*.lean' \) -print | sort)
[[ "$failed" == 0 ]] || exit 1

# Where a folder writes its configurations from tables, they are what the tables give: a configuration or an
# expected.json changed by hand fails here, before anything is run.
while IFS= read -r generator; do
  python3 -I "$generator" --check || failed=1
done < <(find specs -path '*/configs/generate.py' | sort)
[[ "$failed" == 0 ]] || exit 1

[[ "$part" != fast ]] || exec node ../../tools/formal/src/fast.ts .

holds() { find specs -name expected.json -exec cat {} + | jq -es "any(.[]; $1)" > /dev/null; }
tools=()
if holds 'has("lean") | not'; then tools+=(tlc); fi
if holds '.apalache | length > 0'; then tools+=(apalache); fi
if holds 'has("lean")'; then tools+=(lean); fi
[[ "${#tools[@]}" != 0 ]] || { echo 'specs/ holds nothing to check.'; exit 1; }

# The runner skips quietly without its tools unless it is told that this must count.
export CI=1
formal() { node ../../tools/formal/src/cli.ts "$@"; }
formal setup --tools "$(IFS=,; echo "${tools[*]}")"

if [[ "$part" != wide ]]; then
  if [[ " ${tools[*]} " == *' tlc '* ]]; then formal check --tier pr apps/rev-zero || failed=1; fi
  if [[ " ${tools[*]} " == *' lean '* ]]; then formal check --tier lean apps/rev-zero || failed=1; fi
fi
if [[ "$part" != quick && " ${tools[*]} " == *' tlc '* ]]; then
  formal check --tier nightly apps/rev-zero || failed=1
fi
exit "$failed"
