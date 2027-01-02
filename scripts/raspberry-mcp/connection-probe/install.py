"""Root operator: install the MCP connection probe. Verbs: prepare, apply, verify, rollback. No retry.

apply    refuses to replace anything; creates the locked account, the status folder, the code and the units,
         enables the timer and runs the service once.
verify   compares the installed bytes and shows the timer and the age of the last reading.
rollback stops the timer and removes only what apply installed, when the bytes are still the reviewed ones.
"""
import grp
import json
import os
from pathlib import Path
import pwd
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
ACCOUNT, SERVICE, TIMER = 'raspberry-mcp-probe', 'raspberry-mcp-probe.service', 'raspberry-mcp-probe.timer'
LIB = Path('/usr/local/lib/raspberry-mcp-probe')
STATUS = Path('/mnt/data/docker/homeassistant/.mcp-connections')
FACTS = 'raspberry-mcp-probe-facts.service'
FILES = {'probe.py': LIB / 'probe.py', 'facts.py': LIB / 'facts.py', SERVICE: Path('/etc/systemd/system') / SERVICE,
         FACTS: Path('/etc/systemd/system') / FACTS,
         TIMER: Path('/etc/systemd/system') / TIMER}


def need(condition, reason):
    if not condition:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def run(*command):
    return subprocess.run(command, capture_output=True, text=True, timeout=180)


def same():
    return {name: target.is_file() and not target.is_symlink() and target.read_bytes() == (HERE / name).read_bytes()
            for name, target in FILES.items()}


def prepare():
    for group in ('raspberry-mcp', 'raspberry-mcp-edgekey'):
        try:
            grp.getgrnam(group)
        except KeyError:
            need(False, 'group_missing_' + group)
    need(not any(os.path.lexists(path) for path in (LIB, STATUS, *FILES.values())), 'target_exists')
    # The tunnel must write its health address in the file the unit copies; the path only, never the value.
    return {'state': 'prepared', 'tunnel_health_file': Path('/run/raspberry-mcp-tunnel/health-url').is_file(),
            'edge_call_ledger': Path('/var/lib/raspberry-mcp-edge/state/calls.jsonl').is_file()}


def apply():
    before = prepare()
    try:
        pwd.getpwnam(ACCOUNT)
    except KeyError:
        need(run('/usr/sbin/useradd', '--system', '--user-group', '--no-create-home', '--home-dir', '/nonexistent',
                 '--shell', '/usr/sbin/nologin', ACCOUNT).returncode == 0, 'account_failed')
    account = pwd.getpwnam(ACCOUNT)
    need(0 < account.pw_uid < 1000, 'account_unexpected')
    LIB.mkdir(mode=0o755)
    STATUS.mkdir(mode=0o750)
    os.chown(STATUS, account.pw_uid, account.pw_gid)
    for name, target in FILES.items():
        with open(target, 'xb') as output:
            output.write((HERE / name).read_bytes())
        os.chmod(target, 0o644)
    need(run('/usr/bin/systemctl', 'daemon-reload').returncode == 0, 'daemon_reload_failed')
    first = run('/usr/bin/systemctl', 'start', SERVICE).returncode
    timer = run('/usr/bin/systemctl', 'enable', '--now', TIMER).returncode
    return {**before, 'state': 'installed', 'first_run': first, 'timer': timer, **verify()}


def verify():
    try:
        age = round(time.time() - json.loads((STATUS / 'status.json').read_text())['checked_at'])
    except (OSError, ValueError, KeyError):
        age = None
    return {'same_bytes': same(), 'timer_active': run('/usr/bin/systemctl', 'is-active', TIMER).stdout.strip(),
            'reading_age_seconds': age}


def rollback():
    need(all(same().values()), 'installed_bytes_changed')
    run('/usr/bin/systemctl', 'disable', '--now', TIMER)
    run('/usr/bin/systemctl', 'stop', SERVICE)
    # The parent of the status folder belongs to another account: hold the folder itself, never its path.
    parent = os.open(STATUS.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    folder = os.open(STATUS.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    need(os.fstat(folder).st_uid == pwd.getpwnam(ACCOUNT).pw_uid, 'status_folder_replaced')
    for name in ('status.json', 'status.json.tmp'):
        try:
            os.unlink(name, dir_fd=folder)
        except FileNotFoundError:
            pass
    os.rmdir(STATUS.name, dir_fd=parent)
    for target in FILES.values():
        target.unlink(missing_ok=True)
    LIB.rmdir()
    run('/usr/bin/systemctl', 'daemon-reload')
    return {'state': 'removed', 'account_kept_locked': ACCOUNT}


if __name__ == '__main__':
    verbs = {'prepare': prepare, 'apply': apply, 'verify': verify, 'rollback': rollback}
    need(len(sys.argv) == 2 and sys.argv[1] in verbs, 'use_prepare_apply_verify_or_rollback')
    need(os.geteuid() == 0, 'root_required')
    print(json.dumps(verbs[sys.argv[1]]()))
