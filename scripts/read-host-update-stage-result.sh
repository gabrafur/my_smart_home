#!/bin/sh
set -eu

stage="${1:-}"
case "$stage" in
  offsite-backup|dietpi|home-assistant-core|containers|codex-cli|eva-exposure|codex-models|tailscale|raspberry-vault) ;;
  *) echo "Usage: $0 offsite-backup|dietpi|home-assistant-core|containers|codex-cli|eva-exposure|codex-models|tailscale|raspberry-vault" >&2; exit 64 ;;
esac

trigger_dir="${DAILY_UPDATE_TRIGGER_DIR:-/run/daily-update-trigger}"
result_file="$trigger_dir/$stage-result"

case "$trigger_dir" in
  /*) ;;
  *) echo "DAILY_UPDATE_TRIGGER_DIR must be absolute" >&2; exit 64 ;;
esac
[ -d "$trigger_dir" ] || { echo "Host update trigger directory is unavailable" >&2; exit 66; }
[ -r "$result_file" ] || exit 0
sed -n '1p' "$result_file"
