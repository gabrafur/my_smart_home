#!/usr/bin/python3 -ISB
"""Root helper of the nightly tailscale stage of atualizacoes_diarias (docs/VPN_HEALTH_NOTIFICATIONS.md).

Installed root-owned at /usr/local/sbin/smart-home-tailscale-upgrade and called through `sudo -n`
with no arguments by scripts/run-daily-host-update.sh. Tailscale carries the remote access (SSH,
the MCP Funnel, the Home Assistant app away from home), so it has its own stage instead of riding
the generic DietPi `apt-get upgrade`:

* keeps the package on hold, so only this stage upgrades it;
* refreshes only the Tailscale apt list and upgrades only when the candidate is newer;
* refuses before any change when tailscaled is not running or the backend is not Running;
* after the upgrade requires tailscaled active, backend Running, the candidate version and the
  same serve/funnel configuration; otherwise reinstalls the previous version and checks again.

No peer, address, key or hostname is printed. Output: one line
`tailscale=<updated|current|deferred|failed> from=<v> to=<v> backend=<state> serve=<state>
rollback=<state> reason=<code>`. Exit 0 updated/current, 75 deferred, 70 failed with nothing or a
verified rollback left behind, 71 failed with an unconfirmed rollback.
"""
import fcntl, hashlib, json, os, re, subprocess, sys, time

PACKAGE = 'tailscale'
SOURCE_LIST = 'sources.list.d/tailscale.list'
LOCK = '/run/lock/smart-home-tailscale-upgrade.lock'
VERSION = re.compile(r'[0-9]+\.[0-9]+\.[0-9]+(?:[-+~][0-9A-Za-z.+~-]{1,40})?')
APT = ['/usr/bin/apt-get', '-q', '-o', 'DPkg::Lock::Timeout=300', '-o', 'Dpkg::Options::=--force-confold']
SETTLE_SECONDS = 90


class Stop(Exception):
    def __init__(self, state, reason, status, **fields):
        super().__init__(reason)
        self.state, self.reason, self.status, self.fields = state, reason, status, fields


def run(command, timeout=120):
    return subprocess.run(command, capture_output=True, text=True, timeout=timeout,
                          env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C', 'DEBIAN_FRONTEND': 'noninteractive'})


def installed(runner):
    out = runner(['/usr/bin/dpkg-query', '-W', '-f=${Version}', PACKAGE])
    value = out.stdout.strip()
    return value if out.returncode == 0 and VERSION.fullmatch(value) else None


def candidate(runner):
    out = runner(['/usr/bin/apt-cache', 'policy', PACKAGE])
    match = re.search(r'^\s*Candidate:\s*(\S+)\s*$', out.stdout, re.M) if out.returncode == 0 else None
    return match[1] if match and VERSION.fullmatch(match[1]) else None


def newer(runner, left, right):
    return runner(['/usr/bin/dpkg', '--compare-versions', left, 'gt', right]).returncode == 0


def backend(runner):
    if runner(['/usr/bin/systemctl', 'is-active', '--quiet', 'tailscaled']).returncode != 0:
        return 'daemon_inactive'
    out = runner(['/usr/bin/tailscale', 'status', '--json'], timeout=30)
    try:
        state = json.loads(out.stdout).get('BackendState') if out.returncode == 0 else None
    except ValueError:
        state = None
    return {'Running': 'running', 'Starting': 'starting', 'NeedsLogin': 'needs_login', 'Stopped': 'stopped',
            'NeedsMachineAuth': 'needs_machine_auth'}.get(state, 'unknown')


def serve_digest(runner):
    out = runner(['/usr/bin/tailscale', 'serve', 'status', '--json'], timeout=30)
    if out.returncode != 0:
        return None
    try:
        return hashlib.sha256(json.dumps(json.loads(out.stdout or '{}'), sort_keys=True).encode()).hexdigest()
    except ValueError:
        return None


def settle(runner, version, serve, clock, sleep):
    """Wait for tailscaled to come back on `version`; returns (backend, serve_state)."""
    deadline = clock() + SETTLE_SECONDS
    state, serve_state = 'unknown', 'unknown'
    while True:
        state = backend(runner)
        current = serve_digest(runner) if state == 'running' else None
        serve_state = 'preserved' if current == serve else 'changed' if current else 'unknown'
        if state == 'running' and installed(runner) == version and serve_state == 'preserved':
            return state, serve_state
        if clock() >= deadline:
            return state, serve_state
        sleep(3)


def install(runner, version, downgrade=False):
    extra = ['--allow-downgrades'] if downgrade else ['--only-upgrade']
    out = runner([*APT, 'install', '-y', '--allow-change-held-packages', *extra, f'{PACKAGE}={version}'], timeout=1200)
    runner(['/usr/bin/apt-mark', 'hold', PACKAGE])
    return out.returncode


def upgrade(runner=run, clock=time.monotonic, sleep=time.sleep):
    before = installed(runner)
    if before is None:
        raise Stop('failed', 'package_not_installed', 70)
    held = runner(['/usr/bin/apt-mark', 'showhold']).stdout.split()
    if PACKAGE not in held and runner(['/usr/bin/apt-mark', 'hold', PACKAGE]).returncode != 0:
        raise Stop('failed', 'hold_failed', 70, **{'from': before})
    refreshed = runner(['/usr/bin/apt-get', '-q', '-o', 'APT::Update::Lock::Timeout=300',
                        '-o', f'Dir::Etc::sourcelist={SOURCE_LIST}', '-o', 'Dir::Etc::sourceparts=-',
                        '-o', 'APT::Get::List-Cleanup=0', 'update'], timeout=600)
    if refreshed.returncode != 0:
        raise Stop('failed', 'apt_update_failed', 70, **{'from': before})
    target = candidate(runner)
    if target is None:
        raise Stop('failed', 'candidate_unavailable', 70, **{'from': before})
    if not newer(runner, target, before):
        return {'tailscale': 'current', 'from': before, 'to': before, 'backend': backend(runner), 'serve': 'unchanged',
                'rollback': 'not_required', 'reason': 'none'}, 0
    state = backend(runner)
    if state != 'running':
        raise Stop('failed', 'backend_not_running_before', 70, **{'from': before, 'to': target, 'backend': state})
    serve = serve_digest(runner)
    if serve is None:
        raise Stop('failed', 'serve_status_unreadable', 70, **{'from': before, 'to': target, 'backend': state})
    code = install(runner, target)
    if installed(runner) == before:
        raise Stop('failed', 'install_failed' if code else 'install_not_applied', 70,
                   **{'from': before, 'to': target, 'backend': backend(runner)})
    state, serve_state = settle(runner, target, serve, clock, sleep)
    if state == 'running' and serve_state == 'preserved' and installed(runner) == target:
        return {'tailscale': 'updated', 'from': before, 'to': target, 'backend': state, 'serve': serve_state,
                'rollback': 'not_required', 'reason': 'none'}, 0
    reason = 'backend_' + state if state != 'running' else 'serve_' + serve_state if serve_state != 'preserved' else 'version_mismatch'
    install(runner, before, downgrade=True)
    back, back_serve = settle(runner, before, serve, clock, sleep)
    verified = back == 'running' and back_serve == 'preserved' and installed(runner) == before
    raise Stop('failed', reason, 70 if verified else 71, **{'from': before, 'to': target, 'backend': back,
               'serve': back_serve, 'rollback': 'verified' if verified else 'unconfirmed'})


def line(fields):
    order = ('tailscale', 'from', 'to', 'backend', 'serve', 'rollback', 'reason')
    return ' '.join(f'{key}={fields.get(key) or "unknown"}' for key in order)


def main():
    if os.geteuid() != 0 or len(sys.argv) != 1:
        print(line({'tailscale': 'failed', 'reason': 'root_without_arguments_required'}))
        return 64
    fd = os.open(LOCK, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print(line({'tailscale': 'deferred', 'rollback': 'not_required', 'reason': 'already_running'}))
        return 75
    try:
        fields, status = upgrade()
    except Stop as stop:
        fields, status = {'tailscale': stop.state, 'reason': stop.reason, 'rollback': 'not_required', **stop.fields}, stop.status
    except (OSError, subprocess.SubprocessError):
        fields, status = {'tailscale': 'failed', 'reason': 'helper_error'}, 70
    finally:
        os.close(fd)
    print(line(fields))
    return status


if __name__ == '__main__':
    sys.exit(main())
