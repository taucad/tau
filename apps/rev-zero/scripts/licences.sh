#!/usr/bin/env bash
# Lists the licence of everything compiled into the app, for the Licences screen in the settings.
# A crate that ships no licence file needs its text in core/licences, named after the crate or the first
# word of its name. Every other file there is listed as it is, and so is core/physics/licences. core/replicad/licences
# has the texts of what reads scripts, which is in every build. Its other files count only with `replicad`.
# Fails when a crate has no text at all, so nothing is left out unnoticed.
#
# Usage: scripts/licences.sh [replicad]
# Output: App/Resources/Licences.json
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../core"
folders=(licences physics/licences replicad/licences)
features=(--features "scripts,${1:-}")

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
touch "$work/entries" "$work/used"

# entry <name> <version> <licence> <address> <file>...
entry() {
  local name="$1" version="$2" licence="$3" address="$4"
  shift 4
  cat "$@" | jq --raw-input --slurp --arg name "$name" --arg version "$version" --arg licence "$licence" \
    --arg address "$address" '{name: $name, version: $version, licence: $licence, address: $address, text: .}' >> "$work/entries"
}

# Only what ends up in the app: no build tools, no macros.
cargo tree --locked --edges normal,no-proc-macro --target aarch64-apple-ios --prefix none --format '{p}' \
  "${features[@]}" | awk 'NF { print $1 "\t" substr($2, 2) }' | sort -u > "$work/crates"
cargo metadata --locked --format-version 1 --all-features > "$work/metadata"
jq -r '.packages[] | [.name, .version, (.license // "-"), (.repository // "-"), (.manifest_path | sub("/Cargo.toml$"; ""))] | @tsv' \
  "$work/metadata" | sort -u > "$work/packages"

missing=0
while IFS=$'\t' read -r name version licence address folder; do
  # Tau's own code needs no licence from itself.
  [[ "$name" == rev-zero-* || "$name" == tau-* ]] && continue
  grep -qxF "$name"$'\t'"$version" "$work/crates" || continue
  files=()
  while IFS= read -r file; do files+=("$file"); done < <(find "$folder" -maxdepth 1 -type f \
    \( -iname 'licen[cs]e*' -o -iname 'copying*' -o -iname 'notice*' -o -iname 'unlicense*' \) | sort)
  # Where the MIT licence is on offer it is the one used, and its text is the short one.
  if [[ "$licence" != *"AND Apache"* && "$licence" != *"Apache-2.0 AND"* && "${files[*]-}" == *LICENSE-MIT* ]]; then
    kept=()
    for file in "${files[@]}"; do [[ "$(basename "$file")" == LICENSE-APACHE* ]] || kept+=("$file"); done
    files=("${kept[@]}")
  fi
  if [[ ${#files[@]} == 0 ]]; then
    # `oxc.txt` serves oxc and oxc_ast. A file with the crate's full name comes first.
    for folder in "${folders[@]}"; do
      for file in "$folder/$name.txt" "$folder/${name%%[-_]*}.txt"; do
        [[ ${#files[@]} == 0 && -f "$file" ]] && files=("$file")
      done
    done
    [[ ${#files[@]} == 0 ]] || echo "${files[0]}" >> "$work/used"
  fi
  if [[ ${#files[@]} == 0 ]]; then
    echo "$name $version ($licence) ships no licence file. Add its text as core/licences/$name.txt. See $address" >&2
    missing=1
    continue
  fi
  entry "$name" "$version" "$licence" "$address" "${files[@]}"
done < "$work/packages"
[[ "$missing" == 0 ]]

for folder in "${folders[@]}"; do
  [[ "$folder" != replicad/licences || "${1:-}" == replicad ]] || continue
  for file in "$folder"/*.txt; do
    grep -qxF "$file" "$work/used" || entry "$(basename "$file" .txt)" "" "" "" "$file"
  done
done

jq --slurp --compact-output 'sort_by(.name | ascii_downcase)' "$work/entries" > ../App/Resources/Licences.json
echo "$(jq length ../App/Resources/Licences.json) licences listed"
