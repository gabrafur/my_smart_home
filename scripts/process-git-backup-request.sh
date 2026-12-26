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

if [ -f "$processing_file" ] && [ "$trigger_dir" = "$repo_root/homeassistant/.git-backup-trigger" ]; then
  # A crash after the result rename may leave the claim. Reconcile under
  # the worker and maintenance locks. Never call Git from this branch.
  exec 8>"${GIT_BACKUP_MAINTENANCE_LOCK_PATH:-$repo_root/.daily-maintenance.lock}"
  flock -n 8 || exit 75
  [ ! -L "$processing_file" ] && [ ! -L "$result_file" ] &&
    [ -f "$result_file" ] && [ "$result_file" -nt "$processing_file" ] &&
    [ "$(stat -c %s "$result_file")" -le 512 ] || exit 75
  request_id=$(head -c 49 "$processing_file")
  printf '%s\n' "$request_id" | LC_ALL=C grep -Eq '^[0-9]{8}T[0-9]{6}Z-[0-9]{1,20}$' &&
    printf '%s\n' "$request_id" | cmp -s - "$processing_file" || exit 75
  terminal=$(LC_ALL=C awk -v id="$request_id" '
    NR==1 && $0=="request_id=" id {n++}
    NR==2 && /^status=(success|failed|deferred)$/ {n++; state=substr($0,8)}
    NR==3 && /^exit_code=(0|[1-9][0-9]?[0-9]?)$/ {n++; rc=substr($0,11)+0}
    NR==4 && /^reason=[a-z0-9_]+$/ {n++; reason=substr($0,8)}
    NR==5 && /^finished_at=[0-9-]+T[0-9:]+Z$/ {n++}
    END {
      if(NR!=5 || n!=5) exit 1
      if((state=="success" && rc==0 && reason=="none") ||
         (state=="failed" && rc>0 && rc<=255 && rc!=75 && reason!="none") ||
         (state=="deferred" && rc==75 && reason!="none")) print state
      else exit 1
    }' "$result_file") || exit 75
  finished=$(sed -n '5s/^finished_at=//p' "$result_file")
  [ "$(/usr/bin/date -u -d "$finished" '+%Y-%m-%dT%H:%M:%SZ')" = "$finished" ] || exit 75
  held="$trigger_dir/held-$request_id"
  [ ! -e "$held" ] && [ ! -L "$held" ] || exit 75
  if [ "$terminal" = deferred ]; then
    mv -T -- "$processing_file" "$held"
  else
    rm -- "$processing_file"
  fi
  exit 0
elif [ ! -f "$processing_file" ]; then
  [ -f "$request_file" ] || exit 0
  mv "$request_file" "$processing_file" 2>/dev/null || exit 0
fi

# Only a newly claimed, malformed input is safe to quarantine. Never
# infer the outcome of an interrupted execution from a stale result.
if [ -L "$processing_file" ] || [ ! -f "$processing_file" ] ||
   ! request_id=$(LC_ALL=C head -c 65 -- "$processing_file" |
     LC_ALL=C awk 'NR==1 {id=$0} END{if (NR!=1 || length(id)>48) exit 1; print id}') ||
   ! printf '%s\n' "$request_id" | LC_ALL=C grep -Eq '^[0-9]{8}T[0-9]{6}Z-[0-9]{1,20}$' ||
   ! printf '%s\n' "$request_id" | cmp -s - "$processing_file"; then
  rejected=$(mktemp -d "$trigger_dir/rejected.XXXXXXXX")
  mv -T -- "$processing_file" "$rejected/input"
  printf 'status=failed reason=invalid_git_request exit_code=65\n' > "$rejected/result"
  echo "git-backup: invalid_git_request" >&2
  exit 65
fi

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
  GIT_BACKUP_REQUEST_ID="$request_id" "$backup_script"
}
if backup_output=$(run_serialized_backup 2>&1); then
  :
else
  exit_code=$?
  reason=$(printf '%s\n' "$backup_output" |
    sed -n 's/^git-backup-reason=\([a-z0-9_][a-z0-9_]*\)$/\1/p' |
    tail -n 1)
  if [ "$exit_code" -eq 75 ]; then
    # Only Node-RED can authorize another attempt on this installation.
    result_tmp="$trigger_dir/result.tmp.$$"
    {
      printf 'request_id=%s\n' "$request_id"
      printf 'status=deferred\n'
      printf 'exit_code=%s\n' "$exit_code"
      printf 'reason=%s\n' "${reason:-unknown_failure}"
      printf 'finished_at=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    } > "$result_tmp"
    mv "$result_tmp" "$result_file"
    # Retain the receipt and release the queue without another Git execution.
    if [ "$trigger_dir" = "$repo_root/homeassistant/.git-backup-trigger" ]; then
      [ ! -e "$trigger_dir/held-$request_id" ] || exit 75
      mv "$processing_file" "$trigger_dir/held-$request_id"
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
