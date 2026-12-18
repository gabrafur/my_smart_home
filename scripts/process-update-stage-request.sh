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
case "$stage:$resuming" in
  codex-cli:true|raspberry-vault:true)
    # A crash after the atomic result rename can leave a stale claim.
    previous=$(sed -n '1p' "$result_file" 2>/dev/null || true)
    case "$previous" in
      "host-update stage=$stage status=success request_id=$request_id started_at="*|"host-update stage=$stage status=failed request_id=$request_id started_at="*)
        rm -f -- "$processing_file"
        exit 0 ;;
    esac ;;
esac
case "$stage" in
  offsite-backup|dietpi|home-assistant-core|containers|codex-cli|raspberry-vault)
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
# A last-detail file is a diagnostic cache. Bind the two CLI receipts to
# this invocation before publishing the result that Node-RED consumes.
output=$detail_file
case "$stage" in
  codex-cli|raspberry-vault)
    receipt_dir=$(mktemp -d "$trigger_dir/.$stage.XXXXXXXX")
    output="$receipt_dir/$stage-detail"
    trap 'rm -f -- "$output"; rmdir -- "$receipt_dir"' EXIT ;;
esac
set +e
DAILY_OPERATION_ID="$request_id" DAILY_UPDATE_DETAIL_FILE="$output" "$update_script" "$stage"
status=$?
set -e

detail=""
if [ -f "$output" ] && [ ! -L "$output" ]; then
  detail=$(sed -n '1p' "$output" | tr -cd 'A-Za-z0-9_.:= -')
fi
if [ "$output" != "$detail_file" ]; then
  # Check the host protocol, including the helper's own terminal result.
  # A zero exit without a complete receipt is an unconfirmed operation.
  if [ "$status" -eq 0 ] && ! { [ -f "$output" ] && [ ! -L "$output" ] &&
    LC_ALL=C awk -v stage="$stage" '
      function version(s, parts) {
        sub(/^v/,"",s)
        split(s,parts,/[.]/)
        return parts[1]*1000000+parts[2]*1000+parts[3]
      }
      NR == 1 && $1 == "stage=" stage && $2 == "stage_exit=0" && $NF == "mode=production" {
        if (stage == "codex-cli" && $3 == "codex-cli-update" && $4 == "status=success" &&
            $7 ~ /^to=[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$/) {
          same = ($6 == "from=" substr($7,4))
          valid = (NF == 8 && same && $5 == "action=current") ||
            (NF == 9 && $8 == "remote_restart=completed" &&
             ((same && $5 == "action=restarted") || (!same && $5 == "action=updated" &&
               ($6 == "from=missing" || $6 ~ /^from=[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$/))))
        }
        if (stage == "raspberry-vault" && NF == 11 && $9 == "rollback=not_required" && $10 == "reason=none" &&
            $4 ~ /^node_from=v22\.[0-9][0-9]?[0-9]?\.[0-9][0-9]?[0-9]?$/ &&
            $5 ~ /^node_to=v22\.[0-9][0-9]?[0-9]?\.[0-9][0-9]?[0-9]?$/ &&
            $6 ~ /^cli_from=20[0-9][0-9]\.[0-9][0-9]?\.[0-9][0-9]?[0-9]?$/ &&
            $7 ~ /^cli_to=20[0-9][0-9]\.[0-9][0-9]?\.[0-9][0-9]?[0-9]?$/ &&
            version(substr($4,11)) <= version(substr($5,9)) && version(substr($6,10)) <= version(substr($7,8)))
          valid = ($3 == "vault=updated" && $8 == "check=ok") ||
            ($3 == "vault=current" && $8 == "check=skipped" &&
             substr($4,11) == substr($5,9) && substr($6,10) == substr($7,8))
      }
      END {exit !(valid && NR == 1)}
    ' "$output"; }; then
    status=70
    detail="stage=$stage stage_exit=70 reason=stage_receipt_invalid mode=production"
  elif [ -n "$detail" ]; then
    mv -T -- "$output" "$detail_file"
  fi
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

if [ "$output" != "$detail_file" ]; then
  # Keep the claim until the terminal result is visible. On interruption
  # the next invocation reconciles it without starting another CLI update.
  trap - HUP INT TERM
  outcome=success
  suffix=""
  if [ "$status" -ne 0 ]; then outcome=failed; suffix=" exit_code=$status"; fi
  publish_result "host-update stage=$stage status=$outcome request_id=$request_id started_at=$started_at finished_at=$finished_at$suffix $detail"
  rm -f -- "$processing_file"
  exit "$status"
fi

rm -f -- "$processing_file"
trap - HUP INT TERM
if [ "$status" -eq 0 ]; then
  publish_result "host-update stage=$stage status=success request_id=$request_id started_at=$started_at finished_at=$finished_at $detail"
  exit 0
fi

publish_result "host-update stage=$stage status=failed request_id=$request_id started_at=$started_at finished_at=$finished_at exit_code=$status $detail"
exit "$status"
