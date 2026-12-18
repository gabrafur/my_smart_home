#!/bin/sh
set -eu

stage="${1:-}"
case "$stage" in
  offsite-backup|dietpi|home-assistant-core|containers|codex-cli|eva-exposure|codex-models|tailscale|raspberry-vault) ;;
  *) echo "Usage: $0 offsite-backup|dietpi|home-assistant-core|containers|codex-cli|eva-exposure|codex-models|tailscale|raspberry-vault" >&2; exit 64 ;;
esac

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(dirname "$script_dir")
trigger_dir="${DAILY_UPDATE_TRIGGER_DIR:-$repo_root/homeassistant/.daily-update-trigger}"
update_script="${HOST_UPDATE_STAGE_SCRIPT:-$script_dir/run-daily-host-update.sh}"
request_file="$trigger_dir/$stage-requested"
processing_file="$trigger_dir/$stage-processing"
result_file="$trigger_dir/$stage-result"
detail_file="$trigger_dir/$stage-detail"

case "$trigger_dir" in
  /*) ;;
  *) echo "DAILY_UPDATE_TRIGGER_DIR must be absolute" >&2; exit 64 ;;
esac
[ -x "$update_script" ] || { echo "Host update stage script is unavailable: $update_script" >&2; exit 66; }
mkdir -p "$trigger_dir"

resuming=false
if [ ! -f "$processing_file" ]; then
  [ -f "$request_file" ] || exit 0
  mv "$request_file" "$processing_file" 2>/dev/null || exit 0
else
  resuming=true
fi

request_id=$(sed -n '1p' "$processing_file" 2>/dev/null | tr -cd 'A-Za-z0-9_.:-')
[ -n "$request_id" ] || request_id="invalid"
started_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)

publish_result() {
  temporary="$trigger_dir/$stage-result.$$"
  umask 007
  printf '%s\n' "$1" > "$temporary"
  mv "$temporary" "$result_file"
}

restore_request() {
  if [ -f "$processing_file" ]; then
    rm -f -- "$request_file"
    mv "$processing_file" "$request_file"
  fi
  publish_result "host-update stage=$stage status=deferred request_id=$request_id started_at=$started_at finished_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
# A lost worker after admission cannot prove whether a stop already ran.
# Preserve its request. Repeated observer reads keep the same terminal signature.
unresolved() {
  publish_result "host-update stage=$stage status=failed request_id=$request_id finished_at=$(date -u +%Y-%m-%dT%H:%M:%SZ) reason=maintenance_receipt_missing readiness=unknown"
  mv "$processing_file" "$trigger_dir/$stage-unresolved-$$"
  exit 70
}
case "$stage" in
  offsite-backup|dietpi|home-assistant-core|containers)
    if [ "$resuming" = true ]; then unresolved; fi
    trap 'unresolved' HUP INT TERM ;;
  *) trap 'restore_request; exit 75' HUP INT TERM ;;
esac

# A late Git success cannot start a second capture after a standalone
# admission, including an interrupted one. Both workers hold the daily lock.
if [ "$stage" = offsite-backup ] && [ "$trigger_dir" = "$repo_root/homeassistant/.daily-update-trigger" ]; then
  day=$(TZ=America/Sao_Paulo date +%F)
  if [ -d "$repo_root/.local-state/offsite-backup-evidence/git-deferred-$day" ]; then
    publish_result "host-update stage=$stage status=failed request_id=$request_id finished_at=$(date -u +%Y-%m-%dT%H:%M:%SZ) reason=standalone_already_admitted readiness=unknown"
    held=$(mktemp "$trigger_dir/$stage-held-$request_id.XXXXXX")
    mv "$processing_file" "$held"
    exit 70
  fi
fi

publish_result "host-update stage=$stage status=running request_id=$request_id started_at=$started_at"
rm -f -- "$detail_file"
set +e
DAILY_OPERATION_ID="$request_id" DAILY_UPDATE_DETAIL_FILE="$detail_file" "$update_script" "$stage"
status=$?
set -e

detail=""
if [ -r "$detail_file" ]; then
  detail=$(sed -n '1p' "$detail_file" | tr -cd 'A-Za-z0-9_.:= -')
fi
finished_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)

# Keep the same terminal incident and request ID consumed by the Node-RED
# stage parser. A failed operation retains its original reason.
case "$stage:$status:$detail" in
  offsite-backup:0:*mode=production*|home-assistant-core:0:*mode=production*|containers:0:*mode=production*|dietpi:0:*mode=production*)
    case " $detail " in
      *" readiness=ok "*) ;;
      *) status=70; detail="reason=maintenance_return_unconfirmed $detail" ;;
    esac ;;
esac
if [ "$status" -eq 75 ]; then
  restore_request
  trap - HUP INT TERM
  exit 75
fi

rm -f -- "$processing_file"
trap - HUP INT TERM
if [ "$status" -eq 0 ]; then
  publish_result "host-update stage=$stage status=success request_id=$request_id started_at=$started_at finished_at=$finished_at $detail"
  exit 0
fi

publish_result "host-update stage=$stage status=failed request_id=$request_id started_at=$started_at finished_at=$finished_at exit_code=$status $detail"
exit "$status"
