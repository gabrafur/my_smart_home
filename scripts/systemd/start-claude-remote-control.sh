#!/bin/sh
set -eu
umask 077
state_dir="$HOME/.local/state/claude-remote-control"
mkdir -p "$state_dir"
exec flock -n "$state_dir/raspberry.lock" \
  "$HOME/.local/bin/claude" remote-control --spawn same-dir --no-create-session-in-dir \
  >>"$state_dir/raspberry.log" 2>&1
