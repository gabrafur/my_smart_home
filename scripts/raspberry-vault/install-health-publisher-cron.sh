#!/bin/sh
# Installs (idempotently) the per-minute vault health publisher in the owner crontab.
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(dirname "$(dirname "$script_dir")")
begin="# BEGIN Smart home vault health publisher"
end="# END Smart home vault health publisher"
job="* * * * * /usr/bin/flock -n $repo_root/.vault-health-publisher.lock /usr/bin/nice -n 10 /usr/bin/node $repo_root/scripts/raspberry-vault/health-publisher.mjs --publish >> $repo_root/.vault-health-publisher.cron.log 2>&1"

if [ "${1:-}" = "--dry-run" ]; then
  printf '%s\n%s\n%s\n' "$begin" "$job" "$end"
  exit 0
fi
if [ "${1:-}" = "--remove" ]; then
  remove=1
else
  [ "$#" -eq 0 ] || { echo "Usage: $0 [--dry-run|--remove]" >&2; exit 64; }
  remove=0
fi

current=$(mktemp)
updated=$(mktemp)
cleanup() { rm -f -- "$current" "$updated"; }
trap cleanup EXIT HUP INT TERM
crontab -l > "$current" 2>/dev/null || true
awk -v begin="$begin" -v end="$end" '
  $0 == begin { skipping = 1; next }
  $0 == end { skipping = 0; next }
  !skipping { print }
' "$current" > "$updated"
if [ "$remove" -eq 0 ]; then
  printf '%s\n%s\n%s\n' "$begin" "$job" "$end" >> "$updated"
fi
crontab "$updated"
[ "$remove" -eq 1 ] && echo "Removed smart home vault health publisher" || echo "Installed smart home vault health publisher"
