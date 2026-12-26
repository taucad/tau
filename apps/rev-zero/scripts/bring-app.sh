#!/usr/bin/env bash
# For CI. Unpacks the app this run built for the simulator into the current folder.
set -euo pipefail

# A download that breaks off is tried again.
for _ in $(seq 10); do
  id="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/artifacts?name=app" --jq '.artifacts[0].id // empty')" || id=
  if [[ -n "$id" ]] && gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > app.zip && unzip -qo app.zip; then
    tar -xzf app.tar.gz
    exit 0
  fi
  sleep 5
done
echo '::error::The app could not be fetched'
exit 1
