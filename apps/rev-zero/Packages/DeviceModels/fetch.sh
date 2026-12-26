#!/usr/bin/env bash
# Fills a folder with a model of bench/models.json, as `tell` wants it. A file that is there and right is kept.
#
# Usage: fetch.sh <model> <folder>
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
model="$1" folder="$2"
entry="$(jq -e --arg model "$model" '.[$model] // empty' "$here/bench/models.json")" || {
  echo "bench/models.json has no model named $model" >&2
  exit 1
}

right() { [[ -f "$1" && "$(shasum -a 256 "$1" | cut -d ' ' -f 1)" == "$2" ]]; }

mkdir -p "$folder"
from="$(jq -r .from <<< "$entry")"
while IFS=$'\t' read -r name sum; do
  if right "$folder/$name" "$sum"; then continue; fi
  curl --fail --silent --show-error --location --retry 5 --output "$folder/$name.part" "$from/$name"
  right "$folder/$name.part" "$sum" || {
    echo "$name is not the file that was checked" >&2
    exit 1
  }
  mv "$folder/$name.part" "$folder/$name"
done < <(jq -r '.files | to_entries[] | [.key, .value] | @tsv' <<< "$entry")
jq .chat <<< "$entry" > "$folder/chat.json"
cp "$here/$(jq -r .check <<< "$entry")" "$folder/tokens.check.json"
