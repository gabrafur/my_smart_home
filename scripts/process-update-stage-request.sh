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
  if [ -n "$reservation" ] && [ -n "$git_binding" ]; then sync -- "$temporary"; fi
  mv "$temporary" "$result_file"
  if [ -n "$reservation" ] && [ -n "$git_binding" ]; then sync -- "$trigger_dir"; fi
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
  case "$reservation" in
    reserve-containers|reserve-codex-cli) ;; # Keep the bound running receipt on interruption.
    *) publish_result "host-update stage=$stage status=failed request_id=$request_id finished_at=$(date -u +%Y-%m-%dT%H:%M:%SZ) reason=maintenance_receipt_missing readiness=unknown" ;;
  esac
  mv "$processing_file" "$trigger_dir/$stage-unresolved-$$"
  exit 70
}
git_binding=""
reservation=""
if [ "$trigger_dir" = "$repo_root/homeassistant/.daily-update-trigger" ]; then
  case "$stage" in
    dietpi) reservation=reserve-update ;;
    home-assistant-core) reservation=reserve-core ;;
    containers) reservation=reserve-containers ;;
    codex-cli)
      if ! { [ ! -L "$processing_file" ] &&
        printf '%s\n' "$request_id" | LC_ALL=C grep -Eq '^[0-9]{8}T[0-9]{6}Z-[0-9]+$' &&
        printf '%s\nmode=manual\n' "$request_id" | cmp -s - "$processing_file"; }; then
        reservation=reserve-codex-cli
      fi ;;
  esac
fi
if [ -n "$reservation" ]; then
  git_binding=$(/usr/bin/python3 -I -B "$script_dir/offsite-continuity.py" "$reservation" "$request_id" "$resuming") || {
    case "$?" in
      80) # Re-project the private terminal after an interrupted rename.
        publish_result "$git_binding"
        rm -f -- "$processing_file"
        exit 0 ;;
      76) # Bound terminal result already exists. Leave the observer on the first ID.
        sync -- "$result_file" "$trigger_dir" || exit 74
        rm -f -- "$processing_file"
        exit 0 ;;
      78) disposition=refused-admission ;;
      79) disposition=refused-legacy ;;
      # Incomplete evidence, I/O error or ambiguous crash. Keep the original
      # queue record (including its ID), never replace the earlier result.
      *) disposition=unresolved ;;
    esac
    held=$(mktemp "$trigger_dir/$stage-$disposition-XXXXXXXX")
    mv -T -- "$processing_file" "$held"
    exit 70
  }
  # Strip the private clock envelope before publishing either receipt.
  read -r lower upper git_binding <<EOF
$git_binding
EOF
  case "$lower $upper" in "admission_from="*" admission_until="*) ;; *) exit 70 ;; esac
  lower=${lower#admission_from=}
  upper=${upper#admission_until=}
  case "$lower:$upper" in *[!0-9:]*|:*|*:) exit 70 ;; esac
  [ "$lower" -lt "$upper" ] && [ -n "$git_binding" ] || exit 70
  # Success in either bound successor means this invocation made the first
  # durable reservation, even if it inherited the earlier queue rename.
  case "$reservation" in reserve-containers|reserve-codex-cli) resuming=false ;; esac
fi
case "$stage:$resuming" in
  offsite-backup:true|dietpi:true|home-assistant-core:true|containers:true|codex-cli:true|raspberry-vault:true)
    # A crash after the atomic result rename can leave a stale claim.
    previous=$(sed -n '1p' "$result_file" 2>/dev/null || true)
    case "$previous" in
      "host-update stage=$stage status=deferred request_id=$request_id started_at="*" exit_code=75 "*)
        rm -f -- "$processing_file"; exit 0 ;;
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
  if ! git_binding=$(/usr/bin/python3 -I -B "$script_dir/offsite-continuity.py" admit); then
    publish_result "host-update stage=$stage status=failed request_id=$request_id finished_at=$(date -u +%Y-%m-%dT%H:%M:%SZ) reason=offsite_admission_refused readiness=unknown"
    held=$(mktemp "$trigger_dir/$stage-held-$request_id.XXXXXX")
    mv "$processing_file" "$held"
    exit 70
  fi
fi

running="host-update stage=$stage status=running request_id=$request_id started_at=$started_at"
if [ -n "$reservation" ] && [ -n "$git_binding" ]; then running="$running $git_binding"; fi
publish_result "$running"
rm -f -- "$detail_file"
# A last-detail file is a diagnostic cache. Bind the two CLI receipts to
# this invocation before publishing the result that Node-RED consumes.
output=$detail_file
if [ -n "$reservation" ]; then
  # Keep the updater's observation private until the worker has read it.
  receipt_dir=$(mktemp -d "$repo_root/.local-state/offsite-backup-evidence/.$stage.XXXXXXXX")
  output="$receipt_dir/$stage-detail"
  trap 'rm -f -- "$output"; rmdir -- "$receipt_dir"' EXIT
fi
case "$stage:$reservation" in
  codex-cli:|raspberry-vault:)
    receipt_dir=$(mktemp -d "$trigger_dir/.$stage.XXXXXXXX")
    output="$receipt_dir/$stage-detail"
    trap 'rm -f -- "$output"; rmdir -- "$receipt_dir"' EXIT ;;
esac
# Synchronizing the running receipt can consume the last admission budget.
# Check here, after all setup, without changing the direct/manual path.
status=0
if [ -n "$reservation" ]; then
  effect_now=$(date +%s%6N)
  case "$effect_now" in ""|*[!0-9]*) exit 70 ;; esac
  if ! { [ "$effect_now" -ge "$lower" ] && [ "$effect_now" -lt "$upper" ]; }; then
    status=75
    printf '%s\n' "stage=$stage stage_exit=75 reason=admission_expired effect=not_started mode=production" > "$output"
  fi
fi
if [ "$status" -eq 0 ]; then
  DAILY_OPERATION_ID="$request_id" DAILY_UPDATE_DETAIL_FILE="$output" "$update_script" "$stage" || status=$?
fi

detail=""
if [ -f "$output" ] && [ ! -L "$output" ]; then
  if [ -n "$reservation" ]; then
    detail=$(sed -n '1p' "$output" | tr -cd 'A-Za-z0-9_.:=, -')
  else
    detail=$(sed -n '1p' "$output" | tr -cd 'A-Za-z0-9_.:= -')
  fi
fi
if [ -n "$reservation" ] && [ "$stage" != codex-cli ]; then
  # Exit zero alone is not the executor's production receipt. The readiness
  # gate below still checks its value and preserves degraded service facts.
  if [ "$status" -eq 0 ] && ! { [ -n "$detail" ] &&
    printf '%s\n' "$detail" | cmp -s - "$output" &&
    LC_ALL=C awk -v stage="$stage" '
      NR != 1 || $1 != "stage=" stage || $2 != "stage_exit=0" || $NF != "mode=production" {exit 1}
      {
        for (i=1; i<=NF; i++) {
          if (split($i, pair, "=") != 2 || !length(pair[2]) || seen[pair[1]]++) exit 1
          if (pair[1] ~ /^(status|request_id|started_at|finished_at|exit_code|dietpi_request|offsite_request|git_request|parent_request|deadline_ms)$/) exit 1
          field[pair[1]]=pair[2]
        }
        # Degraded readiness is diagnosed by the existing gate below.
        if (field["readiness"] != "ok") next
        if (stage == "home-assistant-core") {
          if (field["image_homeassistant"] !~ /^(held|current|converged)$/ ||
              !(NF == 5 || (NF == 6 && field["publication"] == "deferred"))) exit 1
        } else if (stage == "containers") {
          if (!(NF == 10 || (NF == 11 && field["publication"] == "deferred"))) exit 1
          count=split("portainer mosquitto matter_server zigbee2mqtt appdaemon nodered", images, " ")
          for (i=1; i<=count; i++)
            if (field["image_" images[i]] !~ /^(held|current|converged)$/) exit 1
        } else {
          if (NF != 17 || field["failure_stage"] !~ /^(complete|none)$/ ||
              field["containers_restarted"] !~ /^([0-9]+|unknown)$/) exit 1
          count=split("dropbear dropbear_bin bluez libtomcrypt1 docker_ce docker_ce_cli docker_ce_rootless_extras containerd_io docker_compose_plugin docker_buildx_plugin docker_model_plugin", packages, " ")
          for (i=1; i<=count; i++)
            if (field["pkg_" packages[i]] !~ /^(held|changed|unchanged)$/) exit 1
        }
      }
    ' "$output"; }; then
    status=70
    detail="stage=$stage stage_exit=70 reason=stage_receipt_invalid readiness=unknown"
    rm -f -- "$output"
  elif [ -n "$detail" ]; then
    mv -T -- "$output" "$detail_file"
  fi
elif [ "$output" != "$detail_file" ]; then
  # Check the host protocol, including the helper's own terminal result.
  # A zero exit without a complete receipt is an unconfirmed operation.
  if [ "$status" -eq 0 ] && ! { [ -f "$output" ] && [ ! -L "$output" ] &&
    { [ -z "$reservation" ] || printf '%s\n' "$detail" | cmp -s - "$output"; } &&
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
if [ "$status" -eq 75 ] && { [ "$trigger_dir" != "$repo_root/homeassistant/.daily-update-trigger" ] ||
    { [ "$stage" != offsite-backup ] && [ -z "$reservation" ]; }; }; then
  restore_request
  trap - HUP INT TERM
  exit 75
fi

# A reserved operation is terminal even on deferral. An interrupted
# publication keeps its claim for reconciliation by the same ID.
trap - HUP INT TERM
outcome=success
suffix=""
case "$status" in
  0) ;;
  75) outcome=deferred; suffix=" exit_code=75" ;;
  *) outcome=failed; suffix=" exit_code=$status" ;;
esac
terminal="host-update stage=$stage status=$outcome request_id=$request_id started_at=$started_at finished_at=$finished_at$suffix ${git_binding:+$git_binding }$detail"
if [ -n "$reservation" ]; then
  /usr/bin/python3 -I -B "$script_dir/offsite-continuity.py" seal-result "$stage" "$request_id" "$terminal"
fi
publish_result "$terminal"
rm -f -- "$processing_file"
exit "$status"
