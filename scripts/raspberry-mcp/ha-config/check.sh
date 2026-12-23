#!/bin/bash
# Never reaches Home Assistant: with a credential in place, the first call is skipped.
set -u
if [ ! -e /etc/raspberry-ha-config/credential.json ]; then
  out=$(/usr/local/sbin/raspberry-ha-config reload-resources 2>&1 </dev/null)
  [ "$out" = 'refused: not_enrolled' ] || { echo "unexpected: $out"; exit 1; }
fi
out=$(/usr/local/sbin/raspberry-ha-config enroll 2>&1 </dev/null)
[ "$out" = 'refused: terminal_required' ] || { echo "unexpected: $out"; exit 1; }
