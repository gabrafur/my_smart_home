#!/bin/sh
set -eu

if [ "$#" -eq 0 ]; then
  echo "usage: scripts/run-resource-safe.sh COMMAND [ARG ...]" >&2
  exit 2
fi

refuse() {
  echo "resource-safe: refusing validation; $1" >&2
  exit 75
}

on_pi() {
  case "$(uname -r)" in *-rpi-*) return 0 ;; esac
  grep -aq '^Raspberry Pi' /proc/device-tree/model /sys/firmware/devicetree/base/model 2>/dev/null
}

# The residential host never runs public validation, including nightly backups.
case "$1" in
  --pre-push|--check-broad|--public)
    if on_pi; then
      refuse "full validation requires an isolated PC or CI"
    fi
    [ "$1" = --public ] || exit 0
    shift
    ;;
esac

min_available_kb=${RESOURCE_SAFE_MIN_AVAILABLE_KB:-2097152}
max_disk_percent=${RESOURCE_SAFE_MAX_DISK_PERCENT:-85}
lock_file=${RESOURCE_SAFE_LOCK_FILE:-/tmp/my-smart-home-public-validation.lock}

available_kb=$(awk '/^MemAvailable:/ { print $2; exit }' /proc/meminfo 2>/dev/null || true)
if [ -n "$available_kb" ] && [ "$available_kb" -lt "$min_available_kb" ]; then
  echo "resource-safe: refusing validation; less than 2 GiB of RAM is available" >&2
  exit 75
fi

disk_percent=${RESOURCE_SAFE_DISK_USE_PERCENT:-$(df -P . | awk 'NR == 2 { gsub(/%/, "", $5); print $5 }')}
if [ -n "$disk_percent" ] && [ "$disk_percent" -ge "$max_disk_percent" ]; then
  echo "resource-safe: refusing validation; repository filesystem is at or above ${max_disk_percent}%" >&2
  exit 75
fi

if command -v flock >/dev/null 2>&1; then
  # A shared lock needs no write access. Never truncate a file in /tmp.
  if [ ! -e "$lock_file" ]; then
    (umask 022; set -C; : >"$lock_file") 2>/dev/null || [ -f "$lock_file" ] || refuse "cannot create validation lock"
  fi
  [ -f "$lock_file" ] && [ ! -L "$lock_file" ] && [ -r "$lock_file" ] || refuse "unsafe validation lock"
  exec 9<"$lock_file"
  [ ! -d /proc/self/fd ] || [ "$lock_file" -ef /proc/self/fd/9 ] || refuse "validation lock changed"
  if ! flock -n 9; then
    echo "resource-safe: another broad validation is already running" >&2
    exit 75
  fi
else
  lock_dir="${lock_file}.d"
  if ! mkdir "$lock_dir" 2>/dev/null; then
    echo "resource-safe: another broad validation is already running" >&2
    exit 75
  fi
  cleanup() {
    rmdir "$lock_dir" 2>/dev/null || true
  }
  trap cleanup EXIT HUP INT TERM
fi

# Keep repository validation below interactive SSH and home-automation work.
# `nice` and idle-class `ionice` are best-effort so CI remains portable.
if command -v ionice >/dev/null 2>&1; then
  nice -n 15 ionice -c 3 "$@"
  exit $?
fi
nice -n 15 "$@"
