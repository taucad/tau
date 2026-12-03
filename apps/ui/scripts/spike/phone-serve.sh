#!/usr/bin/env bash
# SPIKE (offline-first course review R3). Not for merge.
#
# Serve the spike build for a phone run: build the UI if needed, write the spike worker variants, and serve them with
# the phone page at /__spike/run.html on port 4173 (plain HTTP; a tunnel gives the phone HTTPS, which a service worker
# needs). Reports the phone saves land in apps/ui/build/spike-reports/.
#
# Usage, from the Tau root on the spike branch:
#   apps/ui/scripts/spike/phone-serve.sh            # builds if apps/ui/build is missing
#   apps/ui/scripts/spike/phone-serve.sh --rebuild  # always builds
# Then, in a second terminal: cloudflared tunnel --url http://localhost:4173
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "${REPO_ROOT}"

if [[ "${1:-}" == "--rebuild" || ! -f apps/ui/build/server/index.js ]]; then
  pnpm nx run ui:build
fi
node apps/ui/scripts/spike/build-spike-worker.mts > /dev/null
echo "Spike worker variants written to apps/ui/build/spike-workers/."
NODE_ENV=production exec node apps/ui/scripts/spike/serve-spike.mts --port "${PORT:-4173}" --host 0.0.0.0
