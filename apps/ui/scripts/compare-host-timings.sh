#!/usr/bin/env bash
#
# Time the same UI paths on two hosts (Netlify staging and the Cloudflare Workers staging spike) and report
# p50/p90 time to first byte per host and path.
#
# Why: the Netlify → Cloudflare comparison needs both hosts measured from one place, in one run, against the same
# staging API (ui-worker-staging.yml, its "Compare timings" job). Each path gets one cold-ish request (the first after
# the warm-up) and then WARM_RUNS warm ones; the cold-ish row is reported on its own, not in the percentiles.
#
# Required env vars:
#   HOSTS        space-separated origins, e.g. "https://taucad.dev https://tau-ui-staging.taucad.workers.dev"
#   PATHS        space-separated paths, e.g. "/ /pricing /community /community.data /health/build"
#   OUT_DIR      directory for timings.csv and summary.md
#
# Optional env vars:
#   API_WARM_URL  URL requested until it answers before timing, to wake the staging API (it scales to zero)
#   WARM_RUNS     warm requests per host and path (default 20)
#
# Usage:
#   HOSTS=... PATHS=... OUT_DIR=out/timings apps/ui/scripts/compare-host-timings.sh
#
# Exit codes:
#   0  Success (the report is written even when a host answers errors; the status is in the CSV)
#   1  Missing env var or curl unavailable

set -euo pipefail

: "${HOSTS:?HOSTS is required}"
: "${PATHS:?PATHS is required}"
: "${OUT_DIR:?OUT_DIR is required}"
WARM_RUNS="${WARM_RUNS:-20}"
command -v curl >/dev/null || { echo "curl is required" >&2; exit 1; }

mkdir -p "$OUT_DIR"
csv="$OUT_DIR/timings.csv"
summary="$OUT_DIR/summary.md"
headers="$(mktemp)"
trap 'rm -f "$headers"' EXIT

if [ -n "${API_WARM_URL:-}" ]; then
  for _ in $(seq 1 12); do
    if curl --silent --fail --output /dev/null --max-time 20 "$API_WARM_URL"; then
      break
    fi
    sleep 5
  done
fi

echo 'host,path,kind,run,status,dns_s,connect_s,tls_s,ttfb_s,total_s,server,cache_status,cache_control' >"$csv"

# One request: append its timings and headers to the CSV.
time_request() {
  local host="$1" path="$2" kind="$3" run="$4" timings server cache_status cache_control
  timings="$(curl --silent --output /dev/null --dump-header "$headers" --max-time 30 \
    --user-agent 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 tau-host-timing' \
    --write-out '%{http_code},%{time_namelookup},%{time_connect},%{time_appconnect},%{time_starttransfer},%{time_total}' \
    "$host$path" || echo '000,0,0,0,0,0')"
  server="$(grep -i '^server:' "$headers" | head -1 | cut -d' ' -f2- | tr -d '\r,' || true)"
  cache_status="$(grep -iE '^(cache-status|cf-cache-status|x-nf-request-id):' "$headers" | grep -i 'cache' | head -1 | cut -d' ' -f2- | tr -d '\r,"' || true)"
  cache_control="$(grep -i '^cache-control:' "$headers" | head -1 | cut -d' ' -f2- | tr -d '\r,' || true)"
  echo "$host,$path,$kind,$run,$timings,$server,$cache_status,$cache_control" >>"$csv"
}

for path in $PATHS; do
  for host in $HOSTS; do
    time_request "$host" "$path" cold 0
  done
  for run in $(seq 1 "$WARM_RUNS"); do
    for host in $HOSTS; do
      time_request "$host" "$path" warm "$run"
    done
  done
done

# p50/p90 of warm TTFB in ms per host and path, plus the cold-ish TTFB and the last status seen.
{
  echo "| Path | Host | Status | Cold-ish TTFB (ms) | Warm p50 TTFB (ms) | Warm p90 TTFB (ms) | Cache |"
  echo "| --- | --- | --- | --- | --- | --- | --- |"
  for path in $PATHS; do
    for host in $HOSTS; do
      # POSIX awk has no sort: sort the warm TTFBs first, then pick the percentiles by rank.
      warm="$(awk -F, -v h="$host" -v p="$path" '$1 == h && $2 == p && $3 == "warm" { print $9 * 1000 }' "$csv" | sort -n)"
      count="$(printf '%s\n' "$warm" | grep -c . || true)"
      [ "$count" -gt 0 ] || continue
      p50="$(printf '%s\n' "$warm" | sed -n "$(((count - 1) / 2 + 1))p")"
      p90="$(printf '%s\n' "$warm" | sed -n "$(((count - 1) * 9 / 10 + 1))p")"
      cold="$(awk -F, -v h="$host" -v p="$path" '$1 == h && $2 == p && $3 == "cold" { print $9 * 1000 }' "$csv")"
      last="$(awk -F, -v h="$host" -v p="$path" '$1 == h && $2 == p && $3 == "warm" { s = $5; c = $12 } END { print s "|" c }' "$csv")"
      printf '| `%s` | %s | %s | %.0f | %.0f | %.0f | %s |\n' "$path" "$host" "${last%%|*}" "${cold:-0}" "$p50" "$p90" "${last#*|}"
    done
  done
} >"$summary"
cat "$summary"
