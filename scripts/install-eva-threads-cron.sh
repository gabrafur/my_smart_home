#!/bin/sh
# Daily: move proven Eva threads into the Eva Codex project, then write the
# report-only retention plan (see docs/EVA_THREADS.md). Idempotent; --remove
# uninstalls.
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(dirname "$script_dir")
begin="# BEGIN Smart home Eva thread organization"
end="# END Smart home Eva thread organization"
run="/usr/bin/nice -n 15 /usr/bin/ionice -c 3 /usr/bin/python3 -I $repo_root/scripts/eva-threads.py"
job="47 5 * * * /usr/bin/flock -n $repo_root/.eva-threads.lock /bin/sh -c '$run reconcile --apply && $run report' >> $repo_root/.eva-threads.cron.log 2>&1"

case "${1:-}" in
  --dry-run) printf '%s\n%s\n%s\n' "$begin" "$job" "$end"; exit 0 ;;
  --remove|"") ;;
  *) echo "Usage: $0 [--dry-run|--remove]" >&2; exit 64 ;;
esac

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
if [ "${1:-}" != --remove ]; then
  printf '%s\n%s\n%s\n' "$begin" "$job" "$end" >> "$updated"
fi
crontab "$updated"
echo "eva threads cron: ${1:-installed}"
