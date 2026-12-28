#!/usr/bin/env bash
# The rules in AGENTS.md that a search can check. A justified exception ends its line with
# `// lint: allow <reason>`.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
failed=0

forbid() {
  local pattern="$1" reason="$2"
  shift 2
  local found
  found="$(grep -rnE "$pattern" "$@" | grep -v 'lint: allow' || true)"
  if [[ -n "$found" ]]; then
    printf '%s\n%s\n\n' "$reason" "$found"
    failed=1
  fi
}

swift=(--include=*.swift App)
rust=(--include=*.rs core/src)

forbid 'fatalError|preconditionFailure|try!|as!|[A-Za-z_)\]]!([ .,)]|$)' 'Never crash on purpose: throw, or return.' "${swift[@]}"
forbid '@unchecked Sendable|nonisolated\(unsafe\)' 'Shared state belongs to an actor or the main actor.' "${swift[@]}"
forbid '(^|[^A-Za-z])print\(|NSLog' 'Use Logger.' "${swift[@]}"
forbid 'import (XCTest|Testing)' 'No unit tests: prove the rule in core/proofs (AGENTS.md).' "${swift[@]}"
forbid '#\[(cfg\(test\)|test)\]' 'No unit tests: prove the rule in core/proofs (AGENTS.md).' "${rust[@]}" core/proofs/src
forbid '\.unwrap\(\)|\.expect\(|panic!|todo!' 'The core returns errors; it does not panic.' "${rust[@]}"
forbid 'import (WebKit|JavaScriptCore)' 'Native only: no web view and no JavaScript.' "${swift[@]}"
forbid '[^A-Za-z]Button\(.*systemImage: "xmark"|RoundButton\(.*symbol: "xmark"|placement: \.(confirmationAction|cancellationAction)' 'The way out of a sheet or panel is at its top left: use .closes or PanelHeader (App/DesignSystem/Closing.swift).' "${swift[@]}"
forbid 'Rev[ ]Zero' 'The name is written Rev0.' App content project.yml docs README.md AGENTS.md

# The proofs of the tree of agents run again only when it or the rules of a turn changed
# (.github/workflows/rev-zero-agents.yml), so it reads nothing else.
if grep -nE '(super|crate)::' core/src/protocol/agents.rs | grep -v 'super::turns::'; then
  printf 'The tree of agents reads only the rules of a turn.\n\n'
  failed=1
fi

# Tau refuses a model it does not list under this exact name, and every request with it.
for model in $(jq -r '.model, .stagingModel // empty' content/pack.json); do
  if ! grep -qF "'$model'" ../libs/api-billing/src/billable-model-qualification.ts; then
    printf 'content/pack.json asks for %s, which is not a model of the gateway.\n\n' "$model"
    failed=1
  fi
done

# A block of instructions that is put in between moves the numbers of those after it.
if ! jq -e '(.instructions | length) as $n | .roles | .coordinator.blocks == [range($n)] and .thread.blocks == [range($n)]' content/pack.json > /dev/null; then
  printf 'content/pack.json: the coordinator and the threads read every block of the instructions. Check the numbers of the other roles too.\n\n'
  failed=1
fi

exit "$failed"
