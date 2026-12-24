#!/usr/bin/env bash
# Bundles Replicad and the example models into one script. Usage: trials/replicad/bundle.sh
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
mkdir -p build/packages
npm install --silent --no-save --prefix build/packages --ignore-scripts replicad@npm:@taulabs/replicad@1.2.1-taulabs.3 esbuild@0.28.1
build/packages/node_modules/@esbuild/*/bin/esbuild models.ts --bundle --format=iife --platform=browser --alias:replicad="$PWD/build/packages/node_modules/replicad" --log-level=warning --outfile=build/models.js
