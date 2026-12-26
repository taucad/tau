#!/usr/bin/env bash
# For CI. Fetches the OpenCascade libraries an earlier run built, because building them takes 25 minutes and the
# repository's cache drops them within the hour. They are kept as an artifact, for 90 days.
#
# Usage: scripts/kept-opencascade.sh <fetch|pack> <device|simulator>
# `fetch` writes `name` and `found` for later steps, and `pack` writes the file to upload.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
action="$1"
target="$2"
file=opencascade.tar.gz
native="core/replicad/native/$target"

if [[ "$action" == pack ]]; then
  tar -czf "$file" -C "$native" lib include
  exit 0
fi

# Everything that decides what is built.
name="rev-zero-opencascade-$target-$(cat scripts/build-replicad.sh core/replicad/occt/* | shasum -a 256 | cut -c1-32)"
echo "name=$name" >> "$GITHUB_OUTPUT"

# Anyone can open a pull request here, and its run can keep a file under any name. So only this repository's own
# branches count, and what goes to a phone comes from the trunk alone.
own='.workflow_run.head_repository_id == .workflow_run.repository_id'
[[ "$target" == device ]] && own+=' and .workflow_run.head_branch == "rev-zero"'
id="$(gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=$name&per_page=100" \
  --jq "[.artifacts[] | select((.expired | not) and $own)][0].id // empty")" || id=
if [[ -z "$id" ]]; then
  echo "No kept build called $name"
  exit 0
fi
kept="$(mktemp -d)"
trap 'rm -rf "$kept"' EXIT
if gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > "$kept/kept.zip" && unzip -q "$kept/kept.zip" -d "$kept"; then
  mkdir -p "$native"
  tar -xzf "$kept/$file" -C "$native"
  echo "found=true" >> "$GITHUB_OUTPUT"
  echo "Fetched $name"
fi
