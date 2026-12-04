#!/usr/bin/env bash
# P5-MEM4 Darwin leg (GitHub Actions macOS runner): P5-MEM3's darwin-run.sh with the arms changed. The Linux method on darwin-arm64:
#   1. prepare the checked-in manifest's pinned darwin-arm64 closure (Microsoft .NET runtime + published Tau layer);
#   2. rebuild PicoGK.dll and Tau.PicoGK.Worker.dll from this tree (the fix's head, plus instrument-worker.py) with the pinned
#      .NET SDK and the pinned PicoGK source with PicoGK.hosted.patch, as prepare-picogk-dotnet.mts --layer publishes
#      them, and copy them over a copy of the prepared closure (closure.sh's step, for osx-arm64);
#   3. run the plan through p5-arm.mts (gc off, edits), switching the tree between #3342's parent and the fix's head per run.
# Arms: O = compute off (fix head), F = fixed 256 MiB (#3342's parent 501f4146a), A = working-set gate (fix head).
# Measurement only; the branch that carries this never merges. Usage: darwin-run.sh <tree> <out-dir> <plan-file> <fix head sha>
set -euo pipefail
TREE=$(cd "$1" && pwd); mkdir -p "$2"; OUT=$(cd "$2" && pwd); PLAN=$(cd "$(dirname "$3")" && pwd)/$(basename "$3")
HERE=$(cd "$(dirname "$0")" && pwd); WORK=${RUNNER_TEMP:-/tmp}/p5mem4; mkdir -p "$WORK"
HEAD_SHA=${4:?fix head sha}; PARENT_SHA=501f4146a79af624560d23331d4591d5a15ed686
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$OUT/driver.log" >&2; }
cp "$HERE"/{p5-arm.mts,fixtures.mts,prepare-closure.mts,instrument-worker.py} "$WORK/"
git -C "$TREE" switch -q --detach "$HEAD_SHA"

# 1. pinned closure
log "prepare closure"
RUN=$WORK/run; mkdir -p "$RUN/node_modules/@taucad"
cp "$WORK/p5-arm.mts" "$WORK/fixtures.mts" "$WORK/prepare-closure.mts" "$RUN/"
for p in middleware:packages/plugins/middleware picogk:packages/plugins/picogk runtime:packages/runtime; do
  ln -sfn "$TREE/${p#*:}" "$RUN/node_modules/@taucad/${p%%:*}"
done
(cd "$RUN" && node --import "file://$TREE/node_modules/@oxc-node/core/register.mjs" \
  prepare-closure.mts "$WORK/store" "$WORK/closure-pinned.json")

# 2. managed worker from this tree
log "build worker"
C=$WORK/cache; mkdir -p "$C"; SDK=$C/dotnet-sdk; G=$C/PicoGK-0e6cf6b6f4993ec16dbcd72d8f27f26b999980f3
curl -fsSL -o "$C/sdk.tar.gz" https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.400/dotnet-sdk-10.0.400-osx-arm64.tar.gz
echo "e440e9a58d4ff7741c8342ac3e086fa9ee2dadc25e01c0449a88317a74cfbd63625b8092c3b2a131ae14b16ab3401e9cc470e578e4c65a72a0b5786bd2308cde  $C/sdk.tar.gz" | shasum -a 512 -c -
mkdir -p "$SDK" && tar -xzf "$C/sdk.tar.gz" -C "$SDK"
curl -fsSL -o "$C/picogk.tar.gz" https://github.com/leap71/PicoGK/archive/0e6cf6b6f4993ec16dbcd72d8f27f26b999980f3.tar.gz
echo "6e188832832241ce5fad3639e2cab63982e4b392eaea367c49a32aac361f4ca5  $C/picogk.tar.gz" | shasum -a 256 -c -
mkdir -p "$G" && tar -xzf "$C/picogk.tar.gz" -C "$G" --strip-components=1
(cd "$G" && GIT_CEILING_DIRECTORIES=$C git apply --whitespace=error-all "$TREE/packages/plugins/picogk/dotnet/PicoGK.hosted.patch")
python3 "$WORK/instrument-worker.py" "$TREE"
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_MULTILEVEL_LOOKUP=0 DOTNET_NOLOGO=1 DOTNET_ROOT=$SDK NUGET_PACKAGES=$C/nuget-packages
P=$TREE/packages/plugins/picogk/dotnet/Tau.PicoGK.Worker/Tau.PicoGK.Worker.csproj
PROPS=(-p:PicoGKProject=$G/PicoGK.csproj -p:PublishReadyToRun=true -p:UseSharedCompilation=false -p:SelfContained=false -p:UseAppHost=false
  -p:Deterministic=true -p:IncludeSourceRevisionInInformationalVersion=false -p:EnableSourceLink=false -p:EnableSourceControlManagerQueries=false -p:DeterministicSourcePaths=false "-p:PathMap=$TREE/=/_/")
"$SDK/dotnet" restore "$P" --runtime osx-arm64 --locked-mode -p:RestorePackagesWithLockFile=true -p:NuGetLockFilePath=packages.lock.json "${PROPS[@]}"
"$SDK/dotnet" publish "$P" --configuration Release --runtime osx-arm64 --self-contained false --no-restore --output "$WORK/tree-main" "${PROPS[@]}"
python3 - "$WORK" <<'PY'
import json,hashlib,os,shutil,sys
w=sys.argv[1]; j=json.load(open(f'{w}/closure-pinned.json')); root=j['options']['runtimePath']; d=f'{w}/closure-main'
shutil.rmtree(d,ignore_errors=True); shutil.copytree(root,d,symlinks=True)
for name in ('PicoGK.dll','Tau.PicoGK.Worker.dll'):
    os.chmod(f'{d}/tau-worker/{name}',0o644); shutil.copyfile(f'{w}/tree-main/{name}',f'{d}/tau-worker/{name}')
j=json.loads(json.dumps(j).replace(root,d))
for r in j['options']['resourceFiles']:
    r['sha256']=hashlib.sha256(open(r['path'],'rb').read()).hexdigest()
json.dump(j,open(f'{w}/closure-main.json','w'),indent=1)
PY
shasum -a 256 "$WORK/closure-main/tau-worker/PicoGK.dll" "$WORK/closure-main/tau-worker/Tau.PicoGK.Worker.dll" | tee -a "$OUT/driver.log"
cp "$WORK/closure-main.json" "$OUT/closure-main.json"

# 3. campaign
node -e 'const o=require("os");console.log(JSON.stringify({totalmem:o.totalmem(),freemem:o.freemem(),availableMemory:process.availableMemory(),constrainedMemory:process.constrainedMemory(),cpus:o.cpus().length,cpu:o.cpus()[0].model}))' | tee "$OUT/host.json"
while read -r tag fixture rep rest; do
  [[ -z "$tag" || "$tag" == \#* ]] && continue
  case $tag in O) arm=off sha=$HEAD_SHA ;; F) arm=memory sha=$PARENT_SHA ;; A) arm=memory sha=$HEAD_SHA ;; esac
  label="$tag-$fixture-$arm-gcoff-edits-r$rep"
  git -C "$TREE" switch -q --detach "$sha"
  git -C "$TREE" rev-parse --short HEAD >"$OUT/$label.log"
  log "start $label free=$(vm_stat | awk '/Pages free/{print $3}') swap=$(sysctl -n vm.swapusage | tr -s ' ')"
  (cd "$RUN" && node --import "file://$TREE/node_modules/@oxc-node/core/register.mjs" p5-arm.mts --fixture "$fixture" --arm "$arm" \
    --gc off --scenario edits --rep "$rep" --tau "$TREE" --closure "$WORK/closure-main.json" \
    --out "$OUT/$label.json" 2>>"$OUT/$label.log") || log "FAILED $label"
  log "end $label"
done <"$PLAN"
git -C "$TREE" switch -q --detach "$HEAD_SHA"
log done
