#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(dirname "$script_dir")
trigger_dir="${GIT_BACKUP_TRIGGER_DIR:-$repo_root/homeassistant/.git-backup-trigger}"
backup_script="${GIT_BACKUP_SCRIPT:-$script_dir/git-backup.sh}"
request_file="$trigger_dir/requested"
processing_file="$trigger_dir/processing"
result_file="$trigger_dir/result"

# Fixed MCP recovery uses a private trigger and existing cron; never re-enter it.
if [ "$trigger_dir" = "$repo_root/homeassistant/.git-backup-trigger" ] &&
   [ -r /usr/local/lib/raspberry-mcp/git_recovery.py ]; then
  /usr/bin/python3 -I -S -B /usr/local/lib/raspberry-mcp/git_recovery.py --poll >/dev/null 2>&1 || :
fi

case "$trigger_dir" in
  /*) ;;
  *) echo "GIT_BACKUP_TRIGGER_DIR must be absolute" >&2; exit 64 ;;
esac
[ -x "$backup_script" ] || { echo "Git backup script is unavailable: $backup_script" >&2; exit 66; }
mkdir -p "$trigger_dir"

if [ ! -f "$processing_file" ]; then
  [ -f "$request_file" ] || exit 0
  mv "$request_file" "$processing_file" 2>/dev/null || exit 0
fi

request_id=$(sed -n '1p' "$processing_file")
case "$request_id" in
  [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z-[0-9]*) ;;
  *) rm -f -- "$processing_file"; echo "Invalid Git backup request" >&2; exit 65 ;;
esac

status=success
exit_code=0
backup_output=""
# The cron bridge uses RESOURCE_SAFE_LOCK_FILE for its lightweight worker
# serialization. Do not leak that private lock into git push: the pre-push
# hook starts the canonical validation through run-resource-safe.sh and must
# use the independent public-validation lock.
run_serialized_backup() {
  # Only this entrypoint acquires the shared lock: container-update workers
  # already hold it when they invoke git-backup.sh as part of their transaction.
  exec 8>"${GIT_BACKUP_MAINTENANCE_LOCK_PATH:-$repo_root/.daily-maintenance.lock}"
  # Allow short minute-worker contention, but bound lock acquisition to 55s.
  if ! flock -w 55 8; then
    printf 'git-backup-reason=maintenance_busy\n'
    return 75
  fi
  unset RESOURCE_SAFE_LOCK_FILE
  "$backup_script"
}
if backup_output=$(run_serialized_backup 2>&1); then
  :
else
  exit_code=$?
  reason=$(printf '%s\n' "$backup_output" |
    sed -n 's/^git-backup-reason=\([a-z0-9_][a-z0-9_]*\)$/\1/p' |
    tail -n 1)
  if [ "$exit_code" -eq 75 ]; then
    # Keep the claimed request in place, but publish the recoverable state so
    # Node-RED can stop waiting and schedule a new observation without raising
    # a definitive-failure alert. The minute worker will resume this same
    # request after the shared validation slot or resource preflight clears.
    result_tmp="$trigger_dir/result.tmp.$$"
    {
      printf 'request_id=%s\n' "$request_id"
      printf 'status=deferred\n'
      printf 'exit_code=%s\n' "$exit_code"
      printf 'reason=%s\n' "${reason:-validation_busy}"
      printf 'finished_at=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    } > "$result_tmp"
    mv "$result_tmp" "$result_file"
    # Only a fresh, explicit validation deferral is eligible. Keep the Git
    # result and ID intact even if the independent capture cannot be verified.
    if [ "$reason" = validation_busy ] &&
       [ "$trigger_dir" = "$repo_root/homeassistant/.git-backup-trigger" ] &&
       [ "$backup_script" = "$script_dir/git-backup.sh" ] &&
       [ "$(TZ=America/Sao_Paulo date +%H)" = 01 ]; then
      /usr/bin/python3 -I -B "$script_dir/offsite-continuity.py" deferred "$request_id" || :
    fi
    exit 75
  fi
  status=failed
fi

if [ "$status" = "success" ]; then
  reason=none
else
  reason=${reason:-unknown_failure}
fi

result_tmp="$trigger_dir/result.tmp.$$"
{
  printf 'request_id=%s\n' "$request_id"
  printf 'status=%s\n' "$status"
  printf 'exit_code=%s\n' "$exit_code"
  printf 'reason=%s\n' "$reason"
  printf 'finished_at=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
} > "$result_tmp"
mv "$result_tmp" "$result_file"
rm -f -- "$processing_file"
[ "$status" = "success" ]
