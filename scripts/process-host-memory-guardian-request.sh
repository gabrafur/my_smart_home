#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(dirname "$script_dir")
trigger_dir="${HOST_MEMORY_GUARDIAN_TRIGGER_DIR:-$repo_root/.local-state/host-memory-guardian}"
guardian_script="${HOST_MEMORY_GUARDIAN_SCRIPT:-$script_dir/host-memory-guardian.mjs}"
state_file="${HOST_MEMORY_GUARDIAN_STATE_FILE:-$trigger_dir/state.json}"
request_file="$trigger_dir/requested"
processing_file="$trigger_dir/processing"
result_file="$trigger_dir/result"

node_bin="${HOST_MEMORY_GUARDIAN_NODE_BIN:-}"
if [ -z "$node_bin" ]; then
  if [ -x /usr/bin/node ]; then
    node_bin=/usr/bin/node
  else
    node_bin=$(command -v node 2>/dev/null || true)
  fi
fi

case "$trigger_dir" in
  /*) ;;
  *) echo "HOST_MEMORY_GUARDIAN_TRIGGER_DIR must be absolute" >&2; exit 64 ;;
esac
case "$node_bin" in
  /*) ;;
  *) echo "Host memory guardian Node.js runtime is unavailable" >&2; exit 69 ;;
esac
[ -x "$node_bin" ] || { echo "Host memory guardian Node.js runtime is unavailable" >&2; exit 69; }
[ -f "$guardian_script" ] || { echo "Host memory guardian is unavailable" >&2; exit 66; }
mkdir -p "$trigger_dir"

if [ ! -f "$processing_file" ]; then
  [ -f "$request_file" ] || exit 0
  if ! mv "$request_file" "$processing_file" 2>/dev/null; then
    exit 0
  fi
fi

request_id=$(sed -n '1p' "$processing_file" 2>/dev/null | tr -cd 'A-Za-z0-9_.:-')
[ -n "$request_id" ] || request_id="invalid"

publish_result() {
  temporary="$trigger_dir/result.$$"
  umask 007
  printf '%s\n' "$1" > "$temporary"
  mv "$temporary" "$result_file"
}

# The single result slot is overwritten by the next request. Terminal results
# are also appended to a bounded history so a later run cannot erase the
# evidence of an earlier failure. Retention is best effort and never changes
# the outcome reported to the caller.
history_limit="${HOST_MEMORY_GUARDIAN_HISTORY_LIMIT:-200}"
case "$history_limit" in
  ''|*[!0-9]*|0) history_limit=200 ;;
esac
retain_result() {
  history="$trigger_dir/result-history.log"
  temporary="$trigger_dir/result-history.$$"
  umask 007
  {
    if [ -f "$history" ] && [ ! -L "$history" ] && [ "$history_limit" -gt 1 ]; then
      tail -n "$((history_limit - 1))" "$history"
    fi
    printf '%s\n' "$1"
  } > "$temporary" && mv "$temporary" "$history"
}

# The rolling history covers only a few hours. Keep the lowest available memory of each
# UTC day (last 30 days) so the nightly update window can still be checked later. The
# file is rewritten only when the day's minimum drops.
retain_daily_minimum() {
  minimum="$trigger_dir/daily-minimum.log"
  temporary="$trigger_dir/daily-minimum.$$"
  available=$(printf '%s\n' "$1" | sed -n 's/.* available_mib=\([0-9][0-9]*\) .*/\1/p')
  day=$(printf '%s\n' "$1" | sed -n 's/.* checked_at=\([0-9]\{4\}-[0-9][0-9]-[0-9][0-9]\)T.*/\1/p')
  [ -n "$available" ] && [ -n "$day" ] || return 0
  [ ! -L "$minimum" ] || return 0
  current=$(awk -v d="$day" '$1 == d {print $2}' "$minimum" 2>/dev/null | head -n 1)
  [ -z "$current" ] || [ "$available" -lt "$current" ] || return 0
  umask 007
  {
    [ -f "$minimum" ] && awk -v d="$day" '$1 != d' "$minimum" | tail -n 29
    printf '%s %s %s\n' "$day" "$available" "$1"
  } > "$temporary" && mv "$temporary" "$minimum"
}

# Weekly disk slowness trend (05/12/2026): per UTC day (last 30) count the slow readings
# (write above 500 ms or more than 5 blocked tasks, the SD card alert limits), the slow
# readings that came right after a gap of more than 180 s (a stall), and the worst values.
# Written only on slow readings, so a healthy disk adds no writes.
retain_daily_storage() {
  storage="$trigger_dir/daily-storage.log"
  temporary="$trigger_dir/daily-storage.$$"
  write_ms=$(printf '%s\n' "$1" | sed -n 's/.* sd_write_ms=\([0-9][0-9]*\) .*/\1/p')
  blocked=$(printf '%s\n' "$1" | sed -n 's/.* blocked_tasks=\([0-9][0-9]*\) .*/\1/p')
  at=$(printf '%s\n' "$1" | sed -n 's/.* checked_at=\([0-9]\{4\}-[0-9][0-9]-[0-9][0-9]T[0-9:]*Z\) .*/\1/p')
  [ -n "$write_ms" ] && [ -n "$blocked" ] && [ -n "$at" ] || return 0
  [ "$write_ms" -gt 500 ] || [ "$blocked" -gt 5 ] || return 0
  [ ! -L "$storage" ] || return 0
  stall=0
  previous=$(tail -n 2 "$trigger_dir/result-history.log" 2>/dev/null | head -n 1 |
    sed -n 's/.* checked_at=\([0-9]\{4\}-[0-9][0-9]-[0-9][0-9]T[0-9:]*Z\) .*/\1/p')
  if [ -n "$previous" ] && [ "$previous" != "$at" ]; then
    now_s=$(date -u -d "$at" +%s 2>/dev/null || :)
    previous_s=$(date -u -d "$previous" +%s 2>/dev/null || :)
    case "$now_s:$previous_s" in
      :*|*:|*[!0-9:]*) ;;
      *) [ "$((now_s - previous_s))" -le 180 ] || stall=1 ;;
    esac
  fi
  umask 007
  { [ -f "$storage" ] && cat "$storage"; } | awk -v d="${at%%T*}" -v w="$write_ms" -v b="$blocked" -v s="$stall" '
    $1 == d { for (i = 2; i <= NF; i++) { split($i, kv, "="); v[kv[1]] = kv[2] }; next }
    { print }
    END {
      ww = v["worst_write_ms"] + 0; if (w + 0 > ww) ww = w
      wb = v["worst_blocked"] + 0; if (b + 0 > wb) wb = b
      printf "%s slow=%d stalls=%d worst_write_ms=%d worst_blocked=%d\n", d, v["slow"] + 1, v["stalls"] + s, ww, wb
    }' | tail -n 30 > "$temporary" && mv "$temporary" "$storage"
}

publish_result "host-memory-guardian status=running request_id=$request_id checked_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
set +e
output=$("$node_bin" "$guardian_script" --state-file "$state_file" 2>&1)
status=$?
set -e
rm -f -- "$processing_file"

checked_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
detail=$(printf '%s\n' "$output" | tail -n 1 | tr -cd 'A-Za-z0-9_.:= -' | cut -c 1-600)
if [ "$status" -eq 0 ] && printf '%s\n' "$detail" | grep -q '^memory-guardian status='; then
  publish_result "host-$detail request_id=$request_id checked_at=$checked_at"
  retain_result "host-$detail request_id=$request_id checked_at=$checked_at exit_code=0" || :
  retain_daily_minimum "host-$detail request_id=$request_id checked_at=$checked_at exit_code=0" || :
  retain_daily_storage "host-$detail request_id=$request_id checked_at=$checked_at exit_code=0" || :
  exit 0
fi

reason=$(printf '%s' "$detail" | tr ' ' '_' | cut -c 1-160)
[ -n "$reason" ] || reason="guardian_failed"
publish_result "host-memory-guardian status=failed request_id=$request_id checked_at=$checked_at reason=$reason"
retain_result "host-memory-guardian status=failed request_id=$request_id checked_at=$checked_at reason=$reason exit_code=$status" || :
exit 1
