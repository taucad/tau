#!/usr/bin/env bash
# For CI. Waits for the app this run builds for the simulator and unpacks it into the current folder. It starts while
# the app is being built, and the simulator beside it needs longer than that.
set -euo pipefail

run="repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
tries=0
# Seldom, because every part of every change asks, and the repository's hourly allowance is one for all.
for _ in $(seq 60); do
  state="$(gh api "$run/jobs?per_page=100" --jq '.jobs[] | select(.name == "App") | .conclusion // "running"')" || state=unknown
  case "$state" in
    success)
      # A download that breaks off is tried again.
      id="$(gh api "$run/artifacts?name=app" --jq '.artifacts[0].id // empty')" || id=
      if [[ -n "$id" ]] && gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > app.zip && unzip -qo app.zip; then
        tar -xzf app.tar.gz
        exit 0
      fi
      ((++tries < 10)) || break
      sleep 5
      ;;
    running | unknown | "") sleep 20 ;;
    *) echo "::error::The app's build ended with: $state"; exit 1 ;;
  esac
done
echo '::error::The app could not be fetched'
exit 1
