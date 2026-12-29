#!/usr/bin/env bash
#
# Runs the server against a real bucket and uses it with stock Git and with isomorphic-git, through `gateway.ts`, which
# speaks for tau-api with tau-api's own code. Ends with an error if one of them disagrees with the server.
#
# Usage: apps/git-server/scripts/check.sh
#
# Needs Git, Docker, curl, jq, Rust and an installed workspace. Starts a MinIO of its own on port 9100, and uses
# ports 3100, 3101, 3200 and 3201. All of it is gone at the end.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
IMAGE=$(sed -n 's/^ *image: \(pgsty\/minio.*\)/\1/p' "$ROOT/infra/docker-compose.yml" | head -1)
WORK=$(mktemp -d)
export NO_PROXY=127.0.0.1 no_proxy=127.0.0.1 GIT_TERMINAL_PROMPT=0 GIT_CONFIG_GLOBAL="$WORK/gitconfig"
export TAU_S3_ENDPOINT=http://127.0.0.1:9100 TAU_S3_FORCE_PATH_STYLE=true
export TAU_S3_BUCKET=public TAU_S3_PRIVATE_BUCKET=private
export TAU_S3_ACCESS_KEY_ID=check TAU_S3_SECRET_ACCESS_KEY=check-only-secret
git config --global user.name Check
git config --global user.email check@example.com
git config --global init.defaultBranch main
FIRST=http://127.0.0.1:3200 SECOND=http://127.0.0.1:3201
declare -a STARTED=()

stop() {
  kill "${STARTED[@]}" 2>/dev/null || true
  docker rm --force tau-git-check >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap stop EXIT

fail() {
  echo "FAILED: $1" >&2
  tail -n 20 "$WORK"/*.log >&2
  exit 1
}
ok() { echo "  ok: $1"; }
same() { [ "$2" = "$3" ] || fail "$1: '$2' is not '$3'"; }
# refused <words in the answer> <command…>
refused() {
  local words=$1 answer
  shift
  if answer=$("$@" 2>&1); then fail "$words: was accepted"; fi
  [[ $answer == *"$words"* ]] || fail "$words: the answer was $answer"
  ok "refuses: $words"
}
whole() { git -C "$1" fsck --full --strict >"$WORK/fsck" 2>&1 || fail "fsck: $(cat "$WORK/fsck")"; }
wait_for() {
  for _ in $(seq 200); do
    if curl --silent --fail --output /dev/null "$1"; then return; fi
    sleep 0.1
  done
  fail "$1 does not answer"
}
stored() { # <path> <curl arguments…>
  curl --silent "${@:2}" --aws-sigv4 aws:amz:auto:s3 --user "$TAU_S3_ACCESS_KEY_ID:$TAU_S3_SECRET_ACCESS_KEY" \
    "$TAU_S3_ENDPOINT/private/tenants/user_gateway/repos/$1"
}
server() { # <port> <log>
  PORT=$1 OTEL_METRICS_PORT=$(($1 + 6400)) "$ROOT/apps/git-server/target/release/tau-git" >>"$WORK/$2.log" 2>&1 &
  STARTED+=($!)
  LATEST=$!
  wait_for "http://127.0.0.1:$1/health/ready"
}
operation() { # <operation> <facts> <curl arguments…>
  local operation=$1 facts=$2
  shift 2
  curl --silent --request POST --url-query "facts=$facts" "$FIRST/project/$operation" "$@"
}

cargo build --release --locked --manifest-path "$ROOT/apps/git-server/Cargo.toml"
docker run --detach --name tau-git-check --publish 127.0.0.1:9100:9000 --env MINIO_ROOT_USER=$TAU_S3_ACCESS_KEY_ID \
  --env MINIO_ROOT_PASSWORD=$TAU_S3_SECRET_ACCESS_KEY --env MINIO_DOMAIN=localhost --entrypoint sh "$IMAGE" \
  -c 'mkdir -p /data/public /data/private && exec minio server /data' >/dev/null
wait_for "$TAU_S3_ENDPOINT/minio/health/ready"
server 3100 first
MAIN_SERVER=$LATEST
# Only the second server answers fetches from memory.
# As in the cloud, the second server finds the bucket by a host name of its own. No resolver needs to know that name,
# because MinIO is also given as the proxy.
TAU_GIT_FETCH_FROM_MEMORY=true TAU_S3_FORCE_PATH_STYLE=false TAU_S3_ENDPOINT=http://localhost:9100 \
  HTTP_PROXY=http://127.0.0.1:9100 http_proxy=http://127.0.0.1:9100 server 3101 second
cd "$ROOT"
node --import tsx apps/git-server/scripts/gateway.ts >"$WORK/gateway.log" 2>&1 &
STARTED+=($!)
GATEWAY_PORT=3201 UPSTREAM=http://127.0.0.1:3101 node --import tsx apps/git-server/scripts/gateway.ts \
  >"$WORK/gateway-2.log" 2>&1 &
STARTED+=($!)
for log in gateway gateway-2; do
  for _ in $(seq 200); do grep -q listening "$WORK/$log.log" && break || sleep 0.1; done
done

echo 'Clone, fetch and push'
P=$FIRST/project.git
git init -q "$WORK/a"
cd "$WORK/a"
mkdir -p folder/inner
seq 3000 >folder/inner/long.txt
echo one >short.txt
git add -A && git commit -qm 1 && git push -q "$P" main
for i in 1 2 3 4 5; do
  sed -i "${i}00s/.*/changed $i/" folder/inner/long.txt
  git commit -qam "$i" && git push -q "$P" main
done
git clone -q "$P" ../b && whole ../b
same clone "$(git rev-parse HEAD)" "$(git -C ../b rev-parse HEAD)" && ok clone
git clone -q --depth 2 "$P" ../shallow && whole ../shallow
same shallow "$(git -C ../shallow rev-list --count HEAD)" 2 && ok 'shallow clone'
git -C ../shallow fetch -q --deepen 1
same deepen "$(git -C ../shallow rev-list --count HEAD)" 3 && ok deepen
git -C ../shallow fetch -q --unshallow && whole ../shallow
same unshallow "$(git -C ../shallow rev-list --count HEAD)" 6 && ok unshallow
# Another branch that the client has cut short is not asked for, so its end must stay where it is.
git push -q "$FIRST/ends.git" main~4:refs/heads/main main:refs/heads/other
git clone -q --depth 1 "$FIRST/ends.git" ../ends && git -C ../ends fetch -q --depth 1 origin other:other
git -C ../ends fetch -q --deepen 1 origin main && whole ../ends
same 'the branch asked for' "$(git -C ../ends rev-list --count origin/main)" 2
same 'the other branch' "$(git -C ../ends rev-list --count other)" 1 && ok 'deepen one branch of two'
git tag -am note noted && git tag light && git push -q "$P" noted light
echo two >>short.txt && git commit -qam two && git push -q "$P" main
git -C ../b fetch -q && whole ../b
same fetch "$(git rev-parse HEAD)" "$(git -C ../b rev-parse origin/main)" && ok fetch
same tags "$(git -C ../b tag | wc -l)" 2 && ok 'tags that follow'

echo 'A server that does not know the newest version'
S=$SECOND/project.git
git clone -q "$S" ../old && git clone -q --depth 1 "$S" ../old-shallow
echo three >>short.txt && git commit -qam three && git push -q "$P" main
git -C ../old fetch -q && whole ../old
same 'a new version' "$(git rev-parse HEAD)" "$(git -C ../old rev-parse origin/main)"
echo four >>short.txt && git commit -qam four && git push -q "$P" main
git -C ../old-shallow fetch -q && whole ../old-shallow
same 'a new version, shallow' "$(git rev-parse HEAD)" "$(git -C ../old-shallow rev-parse origin/main)"
ok 'finds what another server took in'
packet() { printf '%04x%s\n' $((${#1} + 5)) "$1"; }
# by_name <server> <branch> <what the client has>
by_name() {
  { packet "want-ref $2 ofs-delta" && printf 0000 && packet "have $3" && packet 'done'; } |
    curl --silent --fail --header 'content-type: application/x-git-upload-pack-request' --data-binary @- "$1"
}
echo five >>short.txt && git commit -qam five && git push -q "$P" main
by_name "$S/git-upload-pack" refs/heads/main "$(git rev-parse HEAD~1)" >"$WORK/named"
same 'a branch by its name' "$(head -n 1 "$WORK/named")" "003d$(git rev-parse HEAD) refs/heads/main"
# What follows the lines for the name and for what both have is the pack.
grep --text --byte-offset --only-matching --max-count=1 PACK "$WORK/named" | cut -d: -f1 >"$WORK/at"
tail -c +$(($(cat "$WORK/at") + 1)) "$WORK/named" | git -C ../old unpack-objects -q
same 'what came with it' "$(git -C ../old rev-parse "$(git rev-parse HEAD)^{tree}")" "$(git rev-parse 'HEAD^{tree}')"
by_name "$S/git-upload-pack" refs/heads/main "$(git rev-parse HEAD)" >"$WORK/named"
same 'a pack with nothing in it' "$(grep --text --count PACK "$WORK/named") $(wc -c <"$WORK/named")" "1 $((61 + 49 + 32))"
same 'a branch that is not there' "$(by_name "$S/git-upload-pack" refs/heads/none "$(git rev-parse HEAD)")" 0000
ok 'gives a branch by its name'

echo 'What a push may not do'
refused GIT_PUSH_REF_DELETION git push "$P" :light
refused GIT_PUSH_REF_NOT_PUSHABLE git push "$P" main:refs/tau/owners/x
git checkout -q -b old HEAD~2
echo z >z && git add z && git commit -qm z
refused GIT_PUSH_NOT_FAST_FORWARD git push -f "$P" old:main
refused GIT_PUSH_CONFLICT_REF_INVALID git push "$P" old:refs/heads/conflicts/x
refused GIT_PUSH_VERSION_TAG_INVALID git push "$P" old:refs/tags/v2
version() { # <tag> <id> <name>
  git tag -f -a "$1" -m note -m "Tau-Tag: {\"version\":2,\"id\":\"$2\",\"name\":\"$3\"}" old >/dev/null
}
ONE=11111111111111111111111111111111 TWO=22222222222222222222222222222222
version v2 $ONE A && git push -q "$P" v2
version v2 $ONE B && git push -q -f "$P" v2 && ok 'renames a version'
version v2 $TWO B
refused GIT_PUSH_VERSION_NUMBER_TAKEN git push -f "$P" v2
echo q >>z && git commit -qam q && version v2 $ONE B
refused GIT_PUSH_VERSION_MOVED git push -f "$P" v2
TREE=$(git rev-parse 'HEAD^{tree}')
PERSON='a <a@example.com> 1700000000 +0000'
OPEN=$(printf 'tree %s\nparent %s\nauthor %s\ncommitter %s\njj:trees %s %s %s\n\nm\n' "$TREE" "$(git rev-parse main)" \
  "$PERSON" "$PERSON" "$TREE" "$TREE" "$TREE" | git hash-object -t commit -w --stdin)
refused GIT_PUSH_CONFLICT_OFF_LINE git push "$P" "$OPEN:refs/heads/main"
refused GIT_PUSH_CONFLICT_OFF_LINE git push "$P" "$(git commit-tree "$TREE" -p "$OPEN" -m child):refs/heads/main"
git push -q "$P" "$OPEN:refs/heads/conflicts/main/device" && ok 'takes a conflict on its own line'
git push -q "$P" "$(git commit-tree "$TREE" -p main -p "$OPEN" -m landed):refs/heads/main" && ok 'takes the decision'
SEALS=refs/tau/seals/$(printf '%064d' 7)
EMPTY=$(git hash-object -t tree -w /dev/null)
SEAL=$(git commit-tree "$EMPTY" -p main -m seal)
git push -q "$P" "$SEAL:$SEALS"
git push -q "$P" "$(git commit-tree "$EMPTY" -p "$SEAL" -p main -m seal):$SEALS" && ok "takes a device's seals"
refused GIT_PUSH_NOT_FAST_FORWARD git push -f "$P" "$(git commit-tree "$EMPTY" -p main -m other):$SEALS"
refused GIT_PUSH_REF_DELETION git push "$P" ":$SEALS"
git checkout -q --orphan log && git rm -rfq . && mkdir events
echo a >events/1 && git add -A && git commit -qm 1 && git push -q "$P" log:refs/tau/chats/c
echo b >>events/1 && git commit -qam 2 && git push -q "$P" log:refs/tau/chats/c && ok 'a log grows'
echo x >events/1 && git commit -qam 3
refused GIT_PUSH_RECORD_REWRITTEN git push "$P" log:refs/tau/chats/c
git checkout -q -b size old
head -c 105000000 /dev/zero >huge && git add huge && git commit -qm huge
refused GIT_PUSH_FILE_TOO_LARGE git push "$P" size
git reset -q --hard old && head -c 300000 /dev/urandom >noise && git add noise && git commit -qm noise
refused 'noise (300000 bytes)' git -c http.extraHeader='x-remaining-bytes: 1000' push "$P" size

echo 'Large files kept elsewhere'
printf 'version https://git-lfs.github.com/spec/v1\noid sha256:%064d\nsize 12\n' 7 >pointer
git add pointer && git commit -qm pointer && git push -q "$P" size
tail -n 1 "$WORK/gateway.log" | grep -q 0000007 || fail 'the receipt does not name the large file'
ok 'the receipt names them'

echo 'What tau-api asks for'
generation() { stored project/manifest.json | jq .generation; }
C=$(git rev-parse old)
reads() { # <input> <git arguments…>
  local input=$1
  shift
  # The server tidies up after a push, which can move the repository in between. As tau-api, ask again then.
  for _ in 1 2 3 4 5; do
    jq --null-input --arg stdin "$input" --argjson generation "$(generation)" \
      '{args: $ARGS.positional, stdin: $stdin, generation: $generation}' --args -- "$@" >"$WORK/ask"
    operation git-read '{}' --data-binary @"$WORK/ask" --output "$WORK/ours"
    grep -qa GIT_REVISION_MOVED "$WORK/ours" || break
  done
  printf %s "$input" | git "$@" >"$WORK/theirs"
  cmp "$WORK/ours" "$WORK/theirs" || fail "git $1"
  ok "git $1"
}
reads '' rev-parse "$C^{tree}"
reads '' ls-tree -r -l -z --full-tree "$C"
reads "$C"$'\n'"$C:short.txt"$'\n'"$(printf %040d 1)"$'\n' cat-file --batch
CONFLICT=refs/heads/conflicts/main/device
same 'removes main' "$(operation remove-ref '{"ref":"refs/heads/main"}' | jq -r .code)" GIT_REF_NOT_REMOVABLE
same 'removes a line' "$(operation remove-ref "{\"ref\":\"$CONFLICT\",\"tip\":\"$OPEN\"}" | jq -r .ref)" $CONFLICT
ok 'removes a decided conflict and nothing else'
(cd "$ROOT" && node --import tsx apps/git-server/scripts/version.ts "$FIRST/project" "$WORK/a" "$C")
ok 'gives one version by its SHA-256 name, and none that it must not'
names() { operation version-name '{}' --data "{\"commit\":\"$1\"}" | jq -r .code; }
same 'a name after a conflict' "$(names "$(git ls-remote "$P" main | cut -f1)")" GIT_VERSION_HAS_NO_NAME
same 'a name of a chat' "$(names "$(git ls-remote "$P" refs/tau/chats/c | cut -f1)")" GIT_VERSION_NOT_FOUND

echo 'Artifacts'
ID=$(printf '%032d' 5) OTHER=$(printf '%032d' 6)
mkdir -p reports/load/.notes && echo '# Load' >reports/load/report.md && echo secret >reports/load/.notes/x
echo part >reports/load/part.stl && git add reports && git commit -qm report && git push -q "$P" size
R=$(git rev-parse HEAD)
artifact() { # <operation> <question> [port of the gateway]
  curl --silent --request POST --data "$2" "${3:-$FIRST}/project/artifact-$1"
}
published() { # <id> <commit> <path> [the number it replaces]
  artifact publish "{\"id\":\"$1\",\"title\":\"Load\",\"path\":\"$3\",\"commit\":\"$2\"${4:+,\"replaces\":$4}}"
}
same 'publishes' "$(published "$ID" "$R" reports/load | jq -c '[.number, has("key")]')" '[1,false]'
same 'and again after a lost answer' "$(published "$ID" "$R" reports/load | jq .number)" 1
same 'moved' "$(published "$ID" "$C" folder | jq -r .code)" ARTIFACT_MOVED
same 'an unsaved version' "$(published "$OTHER" "$(printf %040d 3)" folder | jq -r .code)" ARTIFACT_VERSION_NOT_SAVED
same 'a version of an undecided line' "$(published "$OTHER" "$(git ls-remote "$P" refs/tau/chats/c | cut -f1)" events | jq -r .code)" \
  ARTIFACT_VERSION_NOT_SAVED
same 'no files' "$(published "$OTHER" "$R" nowhere | jq -r .code)" ARTIFACT_EMPTY
same 'a hidden path' "$(published "$OTHER" "$R" reports/load/.notes | jq -r .code)" ARTIFACT_REQUEST_INVALID
same 'a path that climbs' "$(published "$OTHER" "$R" reports/../folder | jq -r .code)" ARTIFACT_REQUEST_INVALID
same 'a large file' "$(published "$OTHER" "$R" pointer | jq -r .code)" ARTIFACT_FILE_ELSEWHERE
same 'its files' "$(artifact open "{\"id\":\"$ID\"}" | jq -c '[.files[].path]')" '["part.stl","report.md"]'
ok 'publishes what is saved, and nothing hidden'
visit() { artifact visit "{\"id\":\"$ID\",\"key\":\"$1\"}" "${2:-$FIRST}"; }
closed() { same "$1" "$(visit "$2" "${3:-$FIRST}" | jq -r .code)" ARTIFACT_NOT_FOUND; }
shared() { artifact share "{\"id\":\"$ID\",\"share\":$1}" | jq -r .key; }
closed 'private without a key' '' && closed 'private with a key' "$(printf %032d 0)" && ok 'starts private'
KEY=$(shared true)
same 'the same key' "$(shared true)" "$KEY"
same 'a visit' "$(visit "$KEY" | jq -c '[keys, .title]')" '[["files","number","publishedAt","title"],"Load"]'
same 'a visit to the other server' "$(visit "$KEY" "$SECOND" | jq -r .title)" Load
closed 'a wrong key' "$(printf %032d 0)"
file() { artifact visit-file "{\"id\":\"$ID\",\"key\":\"$KEY\",\"path\":\"$1\"}"; }
same 'a file' "$(file report.md)" '# Load'
for path in .notes/x short.txt ../short.txt reports/load/report.md /report.md ''; do
  same "a file outside: $path" "$(file "$path" | jq -r .code)" ARTIFACT_NOT_FOUND
done
ok 'a link shows what was published and nothing else'
echo '# Load, again' >reports/load/report.md && git commit -qam again && git push -q "$P" size
same 'still the old version' "$(file report.md)" '# Load'
same 'publishes a newer one' "$(published "$ID" "$(git rev-parse HEAD)" reports/load 1 | jq .number)" 2
same 'the new version' "$(file report.md)" '# Load, again' && ok 'a push changes nothing that is shown, publishing does'
same 'taken back' "$(shared false)" null
closed 'after that' "$KEY" && closed 'on the other server' "$KEY" "$SECOND"
NEXT=$(shared true)
[ "$NEXT" != "$KEY" ] || fail 'the same key came back'
closed 'the old link' "$KEY" && same 'the new link' "$(visit "$NEXT" | jq -r .title)" Load
ok 'a link that was taken back stays closed'
declare -a SHARES=()
for i in $(seq 8); do
  [ $((i % 2)) = 0 ] && at=$FIRST || at=$SECOND
  (echo "$i" >"$WORK/race$i" && artifact publish "{\"id\":\"$(printf %032d "$((i + 10))")\",\"title\":\"$i\",\"path\":\"folder\",\"commit\":\"$C\"}" "$at" >"$WORK/race$i") &
  SHARES+=($!)
done
wait "${SHARES[@]}"
done_=$(cat "$WORK"/race* | jq -s '[.[] | select(.number)] | length')
same 'none is lost' "$(artifact list '{}' | jq '.artifacts | length')" $((done_ + 1))
[ "$done_" -gt 1 ] || fail 'all but one lost the race'
ok "of 8 at once, the $done_ that were confirmed are there"
same 'removes one' "$(artifact remove "{\"id\":\"$ID\"}")" null
closed 'removed' "$NEXT" && ok 'removes one, and its link'

echo 'The library of the browser'
(cd "$ROOT" && node --import tsx apps/git-server/scripts/browser-library.ts "$P")
ok 'clones, fetches, pushes and is refused'

echo 'Many pushes at once, on two servers'
git init -q "$WORK/many" && cd "$WORK/many"
seq 3000 >long.txt && git add -A && git commit -qm 1 && git push -q "$FIRST/many.git" main
for i in $(seq 24); do
  git worktree add -q -b "w$i" "../w$i" main
  (cd "../w$i" && echo "$i" >"file$i" && git add -A && git commit -qm "$i")
done
declare -a PUSHES=()
for i in $(seq 24); do
  (
    cd "../w$i"
    [ $((i % 2)) = 0 ] && at=$FIRST || at=$SECOND
    # A push that loses the race against the other server too often is told to come again.
    for _ in 1 2 3 4 5; do git push -q "$at/many.git" "w$i" 2>>"$WORK/pushes.log" && exit 0; done
    exit 1
  ) &
  PUSHES+=($!)
done
for push in "${PUSHES[@]}"; do wait "$push" || fail 'a push at the same time as others'; done
for i in $(seq 40); do
  sed -i "${i}s/.*/changed $i/" long.txt
  git commit -qam "$i" && git push -q "$([ $((i % 5)) = 0 ] && echo $SECOND || echo $FIRST)/many.git" main
done
git clone -q --mirror "$SECOND/many.git" ../mirror && whole ../mirror
for branch in main $(seq -f 'w%g' 24); do
  same "$branch" "$(git rev-parse "$branch")" "$(git -C ../mirror rev-parse "$branch")"
done
ok 'none is lost'
for _ in $(seq 100); do
  packs=$(stored many/manifest.json | jq '.packs | length')
  [ "$packs" -le 8 ] && break || sleep 0.1
done
[ "$packs" -le 8 ] || fail "$packs packs are left"
ok "$packs packs are left of 65"

echo 'Stopping'
head -c 60000000 /dev/urandom >noise && git add noise && git commit -qm noise && git push -q "$FIRST/large.git" main
git clone -q "$FIRST/large.git" ../large &
CLONE=$!
sleep 0.1
kill -TERM "$MAIN_SERVER"
wait "$CLONE" || fail 'a clone was cut off'
whole ../large
wait "$MAIN_SERVER" || fail 'the server ended with an error'
ok 'an answer that has begun is finished'
server 3100 first
git clone -q "$FIRST/many.git" ../after && whole ../after
same 'after a restart' "$(git rev-parse HEAD~1)" "$(git -C ../after rev-parse HEAD)"
ok 'and all is there after a restart'

echo 'A server that dies between the answer and the file'
git clone -q "$FIRST/project.git" ../crash && cd ../crash
C=$FIRST/crash.git
git push -q "$C" main
for i in 1 2; do
  echo "$i" >>short.txt && git commit -qam "$i" && git push -q "$C" main
done
carried() { stored crash/manifest.json | jq '[.packs[] | select(.carried)] | length'; }
[ "$(carried)" -gt 0 ] || fail 'a small push is not carried'
NEWEST=$(stored crash/manifest.json | jq -r '.packs[-1].key')
file_is() { # <status>
  for _ in $(seq 50); do
    [ "$(stored "crash/$NEWEST" --output /dev/null --write-out '%{http_code}')" = "$1" ] && return || sleep 0.1
  done
  fail "the pack's file is not $1"
}
file_is 200
kill -KILL "$LATEST"
for file in "$NEWEST" "${NEWEST%.pack}.idx"; do stored "crash/$file" --request DELETE; done
file_is 404
echo 3 >>short.txt && git commit -qam 3 && git push -q "$SECOND/crash.git" main
file_is 200
git clone -q "$SECOND/crash.git" ../revived && whole ../revived
same 'after a crash' "$(git rev-parse HEAD)" "$(git -C ../revived rev-parse HEAD)" && ok 'what was carried gets its file'
server 3100 first
git clone -q "$C" ../revived-too && whole ../revived-too && ok 'and the other server has it'
curl --silent --fail --request POST "$FIRST/crash/settle" >/dev/null
same settled "$(carried)" 0
git clone -q "$C" ../settled && whole ../settled
same settled "$(git rev-parse HEAD)" "$(git -C ../settled rev-parse HEAD)" && ok 'settling leaves only files'
git push -q "$C" main && ok 'and pushes go on'
cd ../a

same 'shares once more' "$(artifact share "{\"id\":\"$(printf %032d 11)\",\"share\":true}" | jq -r .title)" 1
LAST=$(artifact list '{}' | jq -r '.artifacts[] | select(.key) | .key')
same tombstone "$(operation tombstone '{}' | jq 'has("purgeAfter")')" true
refused 410 git ls-remote "$P"
refused 410 git ls-remote "$SECOND/project.git"
refused 410 git push "$P" main
same 'a link into a deleted project' \
  "$(artifact visit "{\"id\":\"$(printf %032d 11)\",\"key\":\"$LAST\"}" | jq -r .code)" GIT_REPOSITORY_DELETED
echo 'All agree.'
