#!/usr/bin/env bash
# For CI. Keeps what is slow to build as artifacts of the runs, for later runs to fetch: the repository's cache
# is shared with all of Tau and drops an entry within the hour.
#
# Usage: scripts/kept.sh fetch <what> <device|simulator>   writes `name`, `found` and `run` for later steps
#        scripts/kept.sh name <what> <device|simulator>    writes `name` alone
#        scripts/kept.sh pack <what> <device|simulator>    writes kept.tar.gz, to upload under `name`
#
#   opencascade  the OpenCascade libraries (25 minutes)
#   core         the compiled core as the app links it, for exactly these files (up to 11 minutes)
#   crates       what the core is compiled from, for exactly these versions; its own files may differ
#   archive      the whole app for a phone, unsigned, for exactly these files
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
action="$1"
what="$2"
target="$3"
file=kept.tar.gz

short() { shasum -a 256 | cut -c1-32; }
# The committed files under these paths, by content.
committed() { git ls-tree -r HEAD "$@"; }
compiler="${RUSTUP_TOOLCHAIN:-}"
case "$what" in
  opencascade)
    key="$(cat scripts/build-replicad.sh core/replicad/occt/* | short)"
    root="core/replicad/native/$target"
    paths=(lib include)
    ;;
  core)
    key="$({ echo "$compiler"; committed core scripts/build-core.sh scripts/build-replicad.sh scripts/licences.sh | grep -v 'core/proofs/'; } | short)"
    root=.
    paths=(Packages/RevZeroCore/RevZeroCoreFFI.xcframework Packages/RevZeroCore/Sources/RevZeroCore App/Resources/Licences.json)
    ;;
  crates)
    key="$({ echo "$compiler"; cat scripts/build-core.sh core/Cargo.lock core/Cargo.toml core/replicad/Cargo.toml core/bindgen/Cargo.lock; } | short)"
    root="$HOME"
    here="${PWD#"$HOME"/}"
    paths=(.cargo/registry .cargo/git "$here/core/target" "$here/core/bindgen/target")
    ;;
  archive)
    key="$(git rev-parse HEAD:./ | short)"
    root=.
    paths=(build/RevZero.xcarchive)
    ;;
  *) echo "usage: $0 <fetch|pack> <opencascade|core|crates|archive> <device|simulator>" >&2; exit 2 ;;
esac

if [[ "$action" == pack ]]; then
  # The core's own library is made anew each time.
  [[ "$what" != crates ]] || find core/target -name 'librev_zero_core*' -type f -delete
  tar -czf "$file" --options gzip:compression-level=3 -C "$root" "${paths[@]}"
  ls -lh "$file"
  exit 0
fi

name="rev-zero-$what-$target-$key"
echo "name=$name" >> "$GITHUB_OUTPUT"
[[ "$action" != name ]] || exit 0

# Anyone can open a pull request here, and its run can keep a file under any name. So only runs of this
# repository's own branches count. Whoever can push one of those can also merge into the trunk.
found="$(gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=$name&per_page=100" --jq '[.artifacts[]
  | select((.expired | not) and .workflow_run.head_repository_id == .workflow_run.repository_id)][0]
  | select(.) | "\(.id) \(.workflow_run.id)"')" || found=
if [[ -z "$found" ]]; then
  echo "No kept build called $name"
  exit 0
fi
read -r id run <<< "$found"
kept="$(mktemp -d)"
trap 'rm -rf "$kept"' EXIT
if gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > "$kept/kept.zip" && unzip -q "$kept/kept.zip" -d "$kept"; then
  mkdir -p "$root"
  # OpenCascade was packed under another name before.
  tar -xzf "$kept"/*.tar.gz -C "$root"
  { echo "found=true"; echo "run=$run"; } >> "$GITHUB_OUTPUT"
  echo "Fetched $name, kept by run $run"
fi
