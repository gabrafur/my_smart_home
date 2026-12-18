#!/usr/bin/env bash
# Run the repository validation on the owner's PC (WSL) instead of the loaded Raspberry.
#
# Why: on 20/11/2026 timing-sensitive tests failed under the Pi's own load (load average 6-8
# during validate-public) and refused three publications although they pass alone. The PC has
# 12 cores and no Raspberry components, which is also closer to the public CI runner.
#
# What it does: sends `git archive HEAD` (tracked files only; no .local-secrets, no .env) to a
# fresh folder in WSL, makes it a throwaway git repository (some checks use `git ls-files`),
# and runs `make -k <target>` with Node 20 and Python 3.13 from ~/ci-parity (installed in user
# space, nothing system-wide). It validates the COMMIT, not uncommitted edits.
#
# UID-dependent failures are partial results. Complete validation on an isolated runner.
#
# Usage: scripts/validate-on-pc.sh [make-target]      (default: validate-public)
# Exit:  0 full pass, 1 failed, 2 setup/usage error, 3 unavailable, 4 partial.
# Env:   VALIDATION_PC (default workstation-primary: an SSH alias for the workstation_primary role,
#        defined in the operator's private ~/.ssh/config and reaching the Windows OpenSSH).
set -u
set -o pipefail
target=${1:-validate-public}
[[ "$target" =~ ^[a-z][a-z0-9-]*$ && $# -le 1 ]] || exit 2
host=${VALIDATION_PC:-workstation-primary}
ssh_opts="-o BatchMode=yes -o ConnectTimeout=6 -o ServerAliveInterval=20"
# The Raspberry's SSH key comes from the vault when its wrapper is installed (docs/raspberry-mcp/vault.md).
ssh() { if [ -x /usr/local/bin/raspberry-vault-ssh ]; then /usr/local/bin/raspberry-vault-ssh "$@"; else command ssh "$@"; fi; }
cd "$(git rev-parse --show-toplevel)" || exit 2
log=$(mktemp) || exit 2
trap 'rm -f "$log"' EXIT

# shellcheck disable=SC2086
if ! ssh $ssh_opts "$host" "wsl.exe -e true" >/dev/null 2>&1; then
  echo "validate-on-pc: PC unavailable ($host); defer or use isolated CI." >&2
  exit 3
fi

rev=$(git rev-parse --verify 'HEAD^{commit}') || exit 2
subject_b64=$(git log -1 --format=%s "$rev" | base64 -w0) || exit 2
echo "validate-on-pc: sending HEAD $rev and running make -k $target on $host"
# shellcheck disable=SC2086
git archive --format=tar "$rev" | ssh $ssh_opts "$host" \
  'wsl.exe -e bash -c "rm -rf ~/ci-parity/work && mkdir -p ~/ci-parity/work && tar -x -C ~/ci-parity/work"' || exit 3

# shellcheck disable=SC2086
ssh $ssh_opts "$host" 'wsl.exe -e bash -s' 2>&1 <<REMOTE | tee "$log"
set -euo pipefail
cd ~/ci-parity/work || exit 3
export PATH="\$HOME/ci-parity/node/bin:\$HOME/ci-parity/python/cpython-3.13-linux-x86_64-gnu/bin:\$PATH"
git init -q
git add -A
git -c user.name=ci -c user.email=ci@example.invalid commit -qm "\$(echo $subject_b64 | base64 -d)"
# SourceTest uses git show against this sealed public revision. Fetch on the
# isolated PC only, without shipping the residential object database.
sealed=96da8b178e7c4b9d245bda556a4f978d1e2626c5
GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
  git -c credential.helper= -c http.followRedirects=false fetch --depth=1 --no-tags --no-recurse-submodules \
  https://github.com/gabrafur/my_smart_home.git "\$sealed"
test "\$(git rev-parse --verify 'FETCH_HEAD^{commit}')" = "\$sealed"
git cat-file -e "\$sealed:homeassistant/custom_components/icloud/release_identity.py"
echo "node \$(node -v), \$(python3 -V), \$(nproc) cores, load \$(cut -d' ' -f1 /proc/loadavg)"
make -k --no-print-directory $target
REMOTE
result=("${PIPESTATUS[@]}")
status=${result[0]}
[[ ${result[1]} == 0 ]] || exit 2
if [[ $status == 255 || $status == 3 ]]; then
  echo "validate-on-pc: unavailable; defer or use isolated CI." >&2
  exit 3
fi

if [ "$status" -eq 0 ]; then
  if [[ $target != validate-public ]]; then
    echo "validate-on-pc: PARTIAL for $rev; only $target ran." >&2
    exit 4
  fi
  echo "validate-on-pc: $target passed for $rev"
  exit 0
fi

# Failed: decide whether every failure is a listed Pi-only test.
allow=scripts/validate-on-pc.pi-only.txt
failing=$(grep '^not ok' "$log" | sed 's/^not ok [0-9]* - //')
failed_targets=$(grep -o 'Makefile:[0-9]*: [a-z-]*\] Error' "$log" | sed 's/.*: \(.*\)\] Error/\1/' | sort -u | grep -v "^$target\$")
others=$(printf '%s\n' "$failed_targets" | grep -v '^validate-scripts$' | grep -v '^$')
unlisted=""
# Collect failing titles that match no listed substring.
while IFS= read -r title; do
  [ -z "$title" ] && continue
  hit=no
  while IFS= read -r known; do
    case "$known" in ''|'#'*) continue;; esac
    case "$title" in *"$known"*) hit=yes; break;; esac
  done < "$allow"
  [ "$hit" = no ] && unlisted="$unlisted
  - $title"
done <<TITLES
$failing
TITLES

if [ -z "$unlisted" ] && [ -z "$others" ] && [ -n "$failing" ]; then
  count=$(printf '%s\n' "$failing" | grep -c .)
  echo "validate-on-pc: PARTIAL for $rev; $count UID-dependent failure(s). Complete on isolated CI." >&2
  exit 4
fi
echo "validate-on-pc: $target FAILED for $rev (exit $status)" >&2
[ -n "$unlisted" ] && printf 'validate-on-pc: failing tests not on the Pi-only list:%s\n' "$unlisted" >&2
[ -n "$others" ] && printf 'validate-on-pc: failed make targets besides validate-scripts:\n%s\n' "$others" >&2
exit 1
