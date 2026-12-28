#!/usr/bin/env bash
# Compares the crate with stock Git: on the repository given, and on a small one that is made here.
#
# Usage: libs/git-engine/core/scripts/check.sh [repository, usually this one]
# Needs git 2.45 or later for the SHA-256 names; GIT_FOR_NAMES can name another git than the one on the PATH.
set -euo pipefail

cd "$(dirname "$0")/.."
repository="$(realpath "${1:-.}")"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

# 300 versions of six files. Each changes one line, as a save in Rev0 does.
git init -q -b main "$scratch/small"
awk 'BEGIN {
  srand(1)
  for (f = 0; f < 6; f++) for (l = 0; l < 150; l++) line[f, l] = "cube([" int(rand() * 99) ", " l "]); // " rand()
  for (n = 0; n < 300; n++) {
    printf "commit refs/heads/main\ncommitter a <a@example.com> %d +0000\ndata 1\nx\n", 1700000000 + n * 60
    pick = int(rand() * 6)
    if (n) line[pick, int(rand() * 150)] = "cube([" rand() ", " n "]);"
    for (f = 0; f < 6; f++) if (!n || f == pick) {
      text = ""
      for (l = 0; l < 150; l++) text = text line[f, l] "\n"
      printf "M 100644 inline parts/part%d.scad\ndata %d\n%s\n", f, length(text), text
    }
  }
}' | git -C "$scratch/small" fast-import --quiet
git -C "$scratch/small" repack -adq

cargo build --release --locked --examples
examples=target/release/examples
echo "== The small repository"
"$examples/against_git" "$scratch/small" --scratch "$scratch/a"
echo "== $repository"
"$examples/against_git" "$repository" --scratch "$scratch/b" --commits 50
echo "== SHA-256 names"
"$examples/names256" "$repository" "$scratch/small" "$scratch/c" "${GIT_FOR_NAMES:-git}"
echo "== Speed, on the small repository"
"$examples/speed" "$scratch/small"
