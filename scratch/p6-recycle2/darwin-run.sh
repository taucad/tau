#!/usr/bin/env bash
# P6-RECYCLE2 Darwin leg: the P6 PicoGK darwin-run.sh unchanged except this header. Its "before" tree is main 1ef5a7b8 (with #3577)
# and its "after" tree is the deferred-recycle PR head, so B = main (reuse on), A = head (reuse on), O = head (reuse off).
# For each tree:
#   1. prepare that tree's checked-in manifest's pinned darwin-arm64 closure (Microsoft .NET runtime + published Tau layer);
#   2. rebuild PicoGK.dll (the pinned PicoGK source plus that tree's PicoGK.hosted.patch, unpacked under the tree) and
#      Tau.PicoGK.Worker.dll from the tree with the pinned .NET SDK, and copy them over a copy of the prepared closure
#      (closure.sh's step, for osx-arm64);
# then 3. run the plan through p6-arm.mts (gc off, edits): B = before memory, A = after memory, O = after off.
# Measurement only; the branch that carries this never merges. Usage: darwin-run.sh <after tree> <before tree> <out-dir> <plan-file>
set -euo pipefail
AFTER=$(cd "$1" && pwd); BEFORE=$(cd "$2" && pwd); mkdir -p "$3"; OUT=$(cd "$3" && pwd); PLAN=$(cd "$(dirname "$4")" && pwd)/$(basename "$4")
HERE=$(cd "$(dirname "$0")" && pwd); WORK=${RUNNER_TEMP:-/tmp}/p6rc2; mkdir -p "$WORK"
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$OUT/driver.log" >&2; }
C=$WORK/cache; mkdir -p "$C"; SDK=$C/dotnet-sdk
curl -fsSL -o "$C/sdk.tar.gz" https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.400/dotnet-sdk-10.0.400-osx-arm64.tar.gz
echo "e440e9a58d4ff7741c8342ac3e086fa9ee2dadc25e01c0449a88317a74cfbd63625b8092c3b2a131ae14b16ab3401e9cc470e578e4c65a72a0b5786bd2308cde  $C/sdk.tar.gz" | shasum -a 512 -c -
mkdir -p "$SDK" && tar -xzf "$C/sdk.tar.gz" -C "$SDK"
curl -fsSL -o "$C/picogk.tar.gz" https://github.com/leap71/PicoGK/archive/0e6cf6b6f4993ec16dbcd72d8f27f26b999980f3.tar.gz
echo "6e188832832241ce5fad3639e2cab63982e4b392eaea367c49a32aac361f4ca5  $C/picogk.tar.gz" | shasum -a 256 -c -
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_MULTILEVEL_LOOKUP=0 DOTNET_NOLOGO=1 DOTNET_ROOT=$SDK NUGET_PACKAGES=$C/nuget-packages
for t in before after; do
  if [[ $t == before ]]; then TREE=$BEFORE; else TREE=$AFTER; fi
  log "prepare closure $t ($(git -C "$TREE" rev-parse --short HEAD))"
  RUN=$WORK/run-$t; mkdir -p "$RUN/node_modules/@taucad"
  cp "$HERE/p6-arm.mts" "$HERE/fixtures.mts" "$HERE/prepare-closure.mts" "$RUN/"
  for p in middleware:packages/plugins/middleware picogk:packages/plugins/picogk runtime:packages/runtime; do
    ln -sfn "$TREE/${p#*:}" "$RUN/node_modules/@taucad/${p%%:*}"
  done
  (cd "$RUN" && node --import "file://$TREE/node_modules/@oxc-node/core/register.mjs" \
    prepare-closure.mts "$WORK/store-$t" "$WORK/closure-pinned-$t.json")
  log "build worker $t"
  G=$TREE/out/cache/picogk/PicoGK-0e6cf6b6f4993ec16dbcd72d8f27f26b999980f3; rm -rf "$G"; mkdir -p "$G"
  tar -xzf "$C/picogk.tar.gz" -C "$G" --strip-components=1
  (cd "$G" && GIT_CEILING_DIRECTORIES=$TREE/out git apply --whitespace=error-all "$TREE/packages/plugins/picogk/dotnet/PicoGK.hosted.patch")
  P=$TREE/packages/plugins/picogk/dotnet/Tau.PicoGK.Worker/Tau.PicoGK.Worker.csproj
  PROPS=(-p:PicoGKProject=$G/PicoGK.csproj -p:PublishReadyToRun=true -p:UseSharedCompilation=false -p:SelfContained=false -p:UseAppHost=false
    -p:Deterministic=true -p:IncludeSourceRevisionInInformationalVersion=false -p:EnableSourceLink=false -p:EnableSourceControlManagerQueries=false -p:DeterministicSourcePaths=false "-p:PathMap=$TREE/=/_/")
  "$SDK/dotnet" restore "$P" --runtime osx-arm64 --locked-mode -p:RestorePackagesWithLockFile=true -p:NuGetLockFilePath=packages.lock.json "${PROPS[@]}"
  "$SDK/dotnet" publish "$P" --configuration Release --runtime osx-arm64 --self-contained false --no-restore --output "$WORK/tree-$t" "${PROPS[@]}"
  python3 - "$WORK" "$t" <<'PY'
import json,hashlib,os,shutil,sys
w,t=sys.argv[1],sys.argv[2]; j=json.load(open(f'{w}/closure-pinned-{t}.json')); root=j['options']['runtimePath']; d=f'{w}/closure-{t}'
shutil.rmtree(d,ignore_errors=True); shutil.copytree(root,d,symlinks=True)
for name in ('PicoGK.dll','Tau.PicoGK.Worker.dll'):
    print(t,'pinned',name,hashlib.sha256(open(f'{root}/tau-worker/{name}','rb').read()).hexdigest())
    os.chmod(f'{d}/tau-worker/{name}',0o644); shutil.copyfile(f'{w}/tree-{t}/{name}',f'{d}/tau-worker/{name}')
j=json.loads(json.dumps(j).replace(root,d))
for r in j['options']['resourceFiles']:
    r['sha256']=hashlib.sha256(open(r['path'],'rb').read()).hexdigest()
json.dump(j,open(f'{w}/closure-{t}.json','w'),indent=1)
PY
  shasum -a 256 "$WORK/closure-$t/tau-worker/PicoGK.dll" "$WORK/closure-$t/tau-worker/Tau.PicoGK.Worker.dll" | tee -a "$OUT/driver.log"
  cp "$WORK/closure-$t.json" "$OUT/closure-$t.json"
done

node -e 'const o=require("os");console.log(JSON.stringify({totalmem:o.totalmem(),freemem:o.freemem(),availableMemory:process.availableMemory(),constrainedMemory:process.constrainedMemory(),cpus:o.cpus().length,cpu:o.cpus()[0].model}))' | tee "$OUT/host.json"
while read -r tag fixture rep rest; do
  [[ -z "$tag" || "$tag" == \#* ]] && continue
  case $tag in B) arm=memory t=before TREE=$BEFORE ;; A) arm=memory t=after TREE=$AFTER ;; O) arm=off t=after TREE=$AFTER ;; esac
  label="$tag-$fixture-$arm-gcoff-edits-r$rep"
  git -C "$TREE" rev-parse --short HEAD >"$OUT/$label.log"
  log "start $label free=$(vm_stat | awk '/Pages free/{print $3}') swap=$(sysctl -n vm.swapusage | tr -s ' ')"
  (cd "$WORK/run-$t" && node --import "file://$TREE/node_modules/@oxc-node/core/register.mjs" p6-arm.mts --fixture "$fixture" --arm "$arm" \
    --gc off --scenario edits --rep "$rep" --tau "$TREE" --closure "$WORK/closure-$t.json" \
    --out "$OUT/$label.json" 2>>"$OUT/$label.log") || log "FAILED $label"
  log "end $label"
done <"$PLAN"
log done
