#!/usr/bin/env bash
# Measure the CPU time of the demo Worker (tile range reads) on a deployed site.
#   scripts/measure-cpu.sh https://your-demo.example.workers.dev [worker-name] [minutes-back]
# 1. sends ~300 PMTiles-style range reads (header, directory-sized and tile-sized reads at random offsets) to /tiles/*
# 2. asks Cloudflare's GraphQL Analytics for the CPU time percentiles of that Worker (cpuTime is in microseconds)
# Needs CLOUDFLARE_API_TOKEN (Account Analytics: Read) and CLOUDFLARE_ACCOUNT_ID in the environment; neither is printed.
# Analytics lag a few minutes: run with the 4th argument "no-traffic" later to query only.
set -euo pipefail
URL="${1:?usage: measure-cpu.sh https://site [worker-name] [minutes-back] [no-traffic]}"
NAME="${2:-mood-mapping-demo}"
MINUTES="${3:-30}"
: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN}" "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"

if [ "${4:-}" != "no-traffic" ]; then
  size=$(curl -fsSI "$URL/tiles/region.pmtiles" | tr -d '\r' | awk 'tolower($1)=="content-length:"{print $2}')
  echo "region.pmtiles is $size bytes; sending 300 range reads"
  curl -fsS -o /dev/null -H "Range: bytes=0-16383" "$URL/tiles/region.pmtiles"
  for i in $(seq 1 150); do
    off=$(( (RANDOM * 32768 + RANDOM) % (size - 70000) )); len=$(( RANDOM % 60000 + 500 ))
    curl -fsS -o /dev/null -H "Range: bytes=$off-$((off + len - 1))" "$URL/tiles/region.pmtiles"
  done
  wsize=$(curl -fsSI "$URL/tiles/world.pmtiles" | tr -d '\r' | awk 'tolower($1)=="content-length:"{print $2}')
  for i in $(seq 1 149); do
    off=$(( (RANDOM * 32768 + RANDOM) % (wsize - 70000) )); len=$(( RANDOM % 60000 + 500 ))
    curl -fsS -o /dev/null -H "Range: bytes=$off-$((off + len - 1))" "$URL/tiles/world.pmtiles"
  done
fi

from=$(date -u -d "-${MINUTES} min" +%Y-%m-%dT%H:%M:%SZ); to=$(date -u -d "+1 min" +%Y-%m-%dT%H:%M:%SZ)
query=$(cat <<Q
{"query":"query(\$a:String!,\$s:String!,\$f:Time!,\$t:Time!){viewer{accounts(filter:{accountTag:\$a}){workersInvocationsAdaptive(limit:50,filter:{scriptName:\$s,datetime_geq:\$f,datetime_leq:\$t}){dimensions{status} sum{requests errors subrequests} quantiles{cpuTimeP50 cpuTimeP75 cpuTimeP90 cpuTimeP99 cpuTimeP999 wallTimeP50 wallTimeP99}}}}}","variables":{"a":"$CLOUDFLARE_ACCOUNT_ID","s":"$NAME","f":"$from","t":"$to"}}
Q
)
curl -fsS https://api.cloudflare.com/client/v4/graphql -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H "Content-Type: application/json" --data "$query" |
  node -e '
let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{
  const j=JSON.parse(d);
  if(j.errors){console.error("GraphQL error:",JSON.stringify(j.errors).slice(0,300));process.exit(1)}
  const rows=j.data.viewer.accounts[0].workersInvocationsAdaptive;
  if(!rows.length){console.log("no invocations visible yet (analytics lag): try again in a few minutes with 4th arg no-traffic");return}
  for(const r of rows){const q=r.quantiles;
    console.log(`status=${r.dimensions.status} requests=${r.sum.requests} errors=${r.sum.errors}\n  CPU ms  p50=${q.cpuTimeP50/1000} p75=${q.cpuTimeP75/1000} p90=${q.cpuTimeP90/1000} p99=${q.cpuTimeP99/1000} p99.9=${q.cpuTimeP999/1000}\n  wall ms p50=${q.wallTimeP50/1000} p99=${q.wallTimeP99/1000}  (free-plan limit: 10 ms CPU)`)}
})'
