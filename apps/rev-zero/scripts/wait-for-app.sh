#!/usr/bin/env bash
# For CI. Waits until this run has built the app for the simulator, and unpacks it into the current folder. The
# simulator starts meanwhile, which takes about as long as the build.
set -euo pipefail

for _ in $(seq 240); do
  id="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/artifacts?name=app" --jq '.artifacts[0].id // empty')" || id=
  # A download that breaks off is tried again.
  if [[ -n "$id" ]] && gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > app.zip && unzip -qo app.zip; then
    tar -xzf app.tar.gz
    exit 0
  fi
  ended="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/jobs?per_page=100" \
    --jq '.jobs[] | select(.name == "App") | .conclusion // empty')" || ended=
  [[ -z "$ended" || "$ended" == success ]] || { echo "::error::The app did not build: $ended"; exit 1; }
  sleep 5
done
echo '::error::The app did not arrive in twenty minutes'
exit 1
