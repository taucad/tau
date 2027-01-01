#!/usr/bin/env bash
# Writes the training data of the app's library into a new folder, and proves that all of it is our own (D726): for every case of
# every part the datasheet, the model, the values, what the engine measured and the STEP it wrote, and the values that were
# refused with the reason. core/examples/warehouse.rs says what is in each file. It is not checked in.
#
#   scripts/warehouse-training.sh <new folder> [<part>...]    writes it and proves it
#   scripts/warehouse-training.sh --check <folder>            proves what is there already, and lists the source of each file
#
# JOBS is how many processors work on it, all of them when it is not set. Needs what warehouse-check.sh needs, and jq.
set -euo pipefail

here="$PWD"
cd "$(dirname "${BASH_SOURCE[0]}")/.."
parts="$PWD/content/parts"

fail() {
  echo "FAULT: $*" >&2
  exit 1
}

# What the folder holds is ours when each file in it is named with its source and its hash, each file of a package is the one in
# this repository, and each STEP is what our engine wrote for a case of it. A folder is new when it is written, so nothing else
# can have been in it.
check() {
  local folder="$1" name part line lines=0
  [[ -d "$folder" ]] || fail "There is no $folder."
  cd "$folder"
  local strange
  strange="$(find . -mindepth 1 ! -type d ! -type f; find . -mindepth 1 -maxdepth 1 ! -type d)"
  [[ -z "$strange" ]] || fail "This is no folder of a part, or a link: $strange"
  for part in */; do
    part="${part%/}"
    [[ -f "$part/files.jsonl" && -f "$part/cases.jsonl" ]] || fail "$part does not say what is in it."
    # Every line has a source, and it is ours.
    jq -es 'length > 0 and all(.[]; .source == "own")' "$part/files.jsonl" "$part/cases.jsonl" > /dev/null ||
      fail "$part has a line whose source is not own."
    # The files that are there are those that are listed, byte for byte.
    diff <(jq -r .file "$part/files.jsonl" | LC_ALL=C sort) \
      <(find "$part" -mindepth 1 ! -path "$part/files.jsonl" | sed "s|^$part/||" | LC_ALL=C sort) >&2 ||
      fail "$part has other files than it lists."
    (cd "$part" && jq -r '"\(.sha256)  \(.file)"' files.jsonl | sha256sum --check --quiet --strict) || fail "$part has a changed file."
    # A STEP belongs to one case, and says itself which program wrote it.
    diff <(jq -r '.file | select(endswith(".step"))' "$part/files.jsonl" | LC_ALL=C sort) \
      <(jq -r '.step // empty' "$part/cases.jsonl" | LC_ALL=C sort) >&2 || fail "$part has a STEP of no case."
    while IFS= read -r name; do
      case "$name" in
        cases.jsonl) ;;
        *.step)
          head -c 2000 "$part/$name" | grep -q "Open CASCADE STEP processor" || fail "$part/$name was not written by our engine."
          ;;
        *)
          git -C "$parts" ls-files --error-unmatch "$part/$name" > /dev/null 2>&1 || fail "$part/$name is not in the repository."
          cmp -s "$part/$name" "$parts/$part/$name" || fail "$part/$name is not the file in the repository."
          ;;
      esac
    done < <(jq -r .file "$part/files.jsonl")
    line="$(jq -r --arg part "$part" '"\(.source)  \($part)/\(.file)"' "$part/files.jsonl")"
    echo "$line"
    echo "own  $part/files.jsonl"
    lines=$((lines + $(wc -l < "$part/files.jsonl") + 1))
  done
  # The tables that the numbers were read from are other people's, and stay in cases.json. A datasheet may say where its maker is.
  ! grep -rlE 'https?://|www\.' --exclude=part.usda . >&2 || fail "These files name an address."
  [[ "$lines" == "$(find . -type f | wc -l)" ]] || fail "$lines files were looked at, and there are others."
  echo "All $lines files are our own: $(cat ./*/cases.jsonl | jq -s '"\(map(select(.measured)) | length) cases that were built, \(map(select(.refused)) | length) that were refused"' -r), $(du -sh . | cut -f1)." >&2
}

if [[ "${1:-}" == --check ]]; then
  [[ $# == 2 ]] || fail "Name the folder."
  cd "$here"
  check "$2"
  exit
fi

[[ $# != 0 && "$1" != -* ]] || fail "Name a new folder."
folder="$1"
shift
[[ "$folder" == /* ]] || folder="$here/$folder"
[[ ! -e "$folder" ]] || fail "$folder is there already."
mkdir -p "$folder"
folder="$(cd "$folder" && pwd -P)"
case "$folder/" in "$(git rev-parse --show-toplevel)"/*) rmdir "$folder"; fail "The data does not belong into the repository." ;; esac

target=linux
[[ "$(uname)" != Darwin ]] || target=mac
[[ -d "core/replicad/native/$target/lib" && -f core/replicad/native/replicad.js ]] || scripts/build-replicad.sh "$target"
features=(--quiet --locked --release --manifest-path core/Cargo.toml --features replicad --example warehouse)
cargo build "${features[@]}"
runner="${CARGO_TARGET_DIR:-core/target}/release/examples/warehouse"

started=$SECONDS
all=("$@")
[[ $# != 0 ]] || for part in "$parts"/*/; do all+=("$(basename "$part")"); done
# OpenCascade works on one thing at a time in a process, so each processor has its own. One part after the other, as they become free.
printf '%s\0' "${all[@]}" |
  xargs -0 -n 1 -P "${JOBS:-$(getconf _NPROCESSORS_ONLN)}" sh -c '"$0" "$1" "$3" --training "$2"' "$runner" "$parts" "$folder" ||
  fail "Not every part could be written."
echo "Written in $((SECONDS - started)) s." >&2
check "$folder"
