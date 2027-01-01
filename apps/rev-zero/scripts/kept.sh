#!/usr/bin/env bash
# For CI. Keeps what is slow to build as artifacts of the runs, for later runs to fetch: the repository's cache
# is shared with all of Tau and drops an entry within the hour.
#
# Usage: scripts/kept.sh fetch <what> <device|simulator|mac|linux>   writes `name` and `found` for later steps
#        scripts/kept.sh name <what> <device|simulator|mac|linux>    writes `name` alone
#        scripts/kept.sh seen archive device               writes `seen` when the merged pull request's run took every
#                                                          photograph of exactly these files
#        scripts/kept.sh pack <what> <device|simulator|mac|linux>    writes kept.tar.zst, to upload under `name`
#
#   opencascade  the OpenCascade libraries (25 minutes)
#   core         the compiled core as the app links it and the index of the parts, for exactly these files (up to 11 minutes)
#   crates       what the core is compiled from, for exactly these versions; its own files may differ
#   packages     the app's outside Swift packages, and what Xcode compiled of them and of the app
#   firmware     the image for a Pico W, which is known by its sum
#   archive      the whole app for a phone, unsigned, for exactly these files
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
action="$1"
what="$2"
target="$3"
file=kept.tar.zst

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
    key="$({ echo "$compiler"; committed core content/electronics ../../libs/git-engine scripts/build-core.sh scripts/build-replicad.sh scripts/build-physics.sh scripts/licences.sh scripts/warehouse-index.sh content/parts | grep -vE 'core/proofs/|proofs\.json$'; } | short)"
    root=.
    paths=(Packages/RevZeroCore/RevZeroCoreFFI.xcframework Packages/RevZeroCore/Sources/RevZeroCore App/Resources/Licences.json content/parts/library.json)
    ;;
  crates)
    key="$({ echo "$compiler"; cat scripts/build-core.sh core/Cargo.lock core/Cargo.toml ../../libs/git-engine/core/Cargo.toml ../../libs/git-engine/signing/Cargo.toml core/replicad/Cargo.toml core/analysis/Cargo.toml core/physics/Cargo.toml core/bindgen/Cargo.lock; } | short)"
    root="$HOME"
    here="${PWD#"$HOME"/}"
    paths=(.cargo/registry .cargo/git "$here/core/target" "$here/core/bindgen/target")
    ;;
  packages)
    key="$({ xcodebuild -version; cat project.yml Packages/*/Package.swift; } | short)"
    root=.
    paths=(build/packages build/compiled)
    ;;
  firmware)
    key="$(short < firmware/pico-w/image.sha256)"
    root=.
    paths=(content/firmware/rev0-pico-w.bin)
    ;;
  archive)
    key="$({ echo "$compiler"; git rev-parse HEAD:./ HEAD:libs/git-engine HEAD:.github/actions/rev-zero-core; } | short)"
    root=.
    paths=(build/RevZero.xcarchive)
    ;;
  *) echo "usage: $0 <fetch|pack> <opencascade|core|crates|packages|firmware|archive> <device|simulator|mac|linux>" >&2; exit 2 ;;
esac

if [[ "$action" == pack ]]; then
  # The core's own library is made anew each time.
  [[ "$what" != crates ]] || find core/target -name 'librev_zero_core*' -type f -delete
  # Cargo unpacks the sources again by itself. The tar of Linux takes no options of zstd, whose own level is 3.
  options=(--options zstd:compression-level=3)
  [[ "$target" != linux ]] || options=()
  tar --zstd ${options[@]+"${options[@]}"} --exclude .cargo/registry/src -cf "$file" -C "$root" "${paths[@]}"
  ls -lh "$file"
  exit 0
fi

name="rev-zero-$what-$target-$key"
echo "name=$name" >> "$GITHUB_OUTPUT"
[[ "$action" != name ]] || exit 0

# Anyone can open a pull request here, and its run can keep a file under any name. So only runs of this
# repository's own branches count. What goes to a phone is held to more: it comes from this app's workflow, and from
# the trunk, the merge queue, the branch of the change at hand or a change that was merged. An archive comes from the last run of the pull request merged here,
# or from the merge queue's run of the very commit that landed; nobody can push to a branch of the queue.
# Nothing of a simulator or of Linux goes to a phone, but for the image of a board, which `firmware.sh` checks byte for byte.
is_shipped=true
[[ "$target" != simulator && "$target" != linux ]] || is_shipped=false
filter='(.expired | not) and .workflow_run.head_repository_id == .workflow_run.repository_id'
if [[ "$is_shipped" == true ]]; then
  branch="${GITHUB_HEAD_REF:-}"
  if [[ "$GITHUB_EVENT_NAME" == push ]]; then
    read -r branch head <<< "$(gh api "repos/$GITHUB_REPOSITORY/commits/$GITHUB_SHA/pulls" --jq '[.[]
      | select(.merged_at and .merge_commit_sha == env.GITHUB_SHA and .head.repo.id == .base.repo.id)][0]
      | select(.) | "\(.head.ref) \(.head.sha)"')" || true
  elif [[ "$GITHUB_EVENT_NAME" == merge_group && "$GITHUB_REF_NAME" =~ ^gh-readonly-queue/rev-zero/pr-([0-9]+)- ]]; then
    read -r branch head <<< "$(gh api "repos/$GITHUB_REPOSITORY/pulls/${BASH_REMATCH[1]}" \
      --jq 'select(.head.repo.id == .base.repo.id) | "\(.head.ref) \(.head.sha)"')" || true
  fi
  export branch head="${head:-}"
  if [[ "$what" == archive ]]; then
    filter+=' and ((env.head != "" and .workflow_run.head_sha == env.head)
      or (env.GITHUB_EVENT_NAME == "push" and .workflow_run.head_sha == env.GITHUB_SHA
        and (.workflow_run.head_branch | startswith("gh-readonly-queue/rev-zero/"))))'
  fi
fi
# What the trunk fetched from a merged change it does not keep again, so later changes look there too.
trusted() {
  [[ "$is_shipped" == false || "$what" == archive || "$from" == rev-zero || "$from" == "$branch" \
    || "$from" == gh-readonly-queue/rev-zero/* ]] && return
  gh api "repos/$GITHUB_REPOSITORY/commits/$sha/pulls" \
    --jq 'any(.[]; .merged_at and .base.ref == "rev-zero" and .head.repo.id == .base.repo.id)' | grep -qx true
}
found=
while read -r id run sha from; do
  [[ -n "$id" ]] || continue
  workflow="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run" --jq .path)" || continue
  if [[ "$is_shipped" == false || "$workflow" == .github/workflows/rev-zero.yml ]] && trusted; then
    found=1
    break
  fi
done <<< "$(gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=$name&per_page=100" \
  --jq ".artifacts[] | select($filter) | \"\(.id) \(.workflow_run.id) \(.workflow_run.head_sha) \(.workflow_run.head_branch)\"")"
if [[ -z "$found" ]]; then
  echo "No kept build called $name"
  exit 0
fi
if [[ "$action" == seen ]]; then
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run/jobs?per_page=100" \
    --jq '[.jobs[] | select(.name | startswith("Screens")) | .conclusion] | "seen=\(length > 0 and all(. == "success"))"' \
    | tee -a "$GITHUB_OUTPUT"
  exit 0
fi
kept="$(mktemp -d)"
trap 'rm -rf "$kept"' EXIT
if gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > "$kept/kept.zip" && unzip -q "$kept/kept.zip" -d "$kept"; then
  mkdir -p "$root"
  # Older ones have another name and packing.
  tar -xf "$kept"/*.tar.* -C "$root"
  echo "found=true" >> "$GITHUB_OUTPUT"
  echo "Fetched $name, kept by run $run"
fi
