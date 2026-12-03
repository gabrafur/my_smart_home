"""Root operator: install the passive throttling collector (scripts/host-throttling/).

Verbs (one invocation each, no automatic retry): prepare, apply, verify, rollback.
apply  installs collect.py and the two units only when none exists, creates the status directory
       (root:video 0775, the DynamicUser has only the video group), reloads systemd, enables the timer and
       runs the service once. Nothing else on the host changes.
verify the status file is fresh and well formed and the timer is active.
rollback disables the timer and removes the files it installed (the status directory stays empty).
"""
import grp, hashlib, json, os, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
LIB = Path('/usr/local/lib/raspberry-throttling')
UNITS = Path('/etc/systemd/system')
STATUS_DIR = Path('/mnt/data/docker/homeassistant/.throttling-status')
FILES = {'collect.py': (LIB / 'collect.py', '82f243e8279859e950ca2289907a55046f78fb75dfaff483a8a89a4497ad92f6'),
         'raspberry-throttling-collect.service': (UNITS / 'raspberry-throttling-collect.service', '7a3990fe9770de19bcdbd6f53b155c625781394d8a6b8964da323d38b6efae36'),
         'raspberry-throttling-collect.timer': (UNITS / 'raspberry-throttling-collect.timer', '12c8b4d9a12ccbdb18b4ec3a97425b900e62c8ea53aaa6d7594b8edcd1bfc014')}


def sha(b):
    return hashlib.sha256(b).hexdigest()


def source(name):
    body = (HERE / name).read_bytes()
    assert sha(body) == FILES[name][1], 'source_changed_' + name
    return body


def run(*a):
    return subprocess.run(list(a), capture_output=True, text=True, timeout=60)


def write(path, body):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'wb') as f:
        os.fchmod(f.fileno(), 0o644); f.write(body); f.flush(); os.fsync(f.fileno())


def status():
    try:
        data = json.loads((STATUS_DIR / 'status.json').read_text())
    except (OSError, ValueError):
        return None
    return data


def prepare():
    assert os.geteuid() == 0
    for name in FILES:
        source(name)
    present = [str(t) for t, _ in FILES.values() if t.exists()]
    return {'state': 'prepared', 'already_present': present}


def apply():
    assert os.geteuid() == 0
    assert not any(t.exists() for t, _ in FILES.values()), 'target_exists_inspect'
    LIB.mkdir(mode=0o755, exist_ok=True)
    STATUS_DIR.mkdir(mode=0o775, exist_ok=True)
    os.chown(STATUS_DIR, 0, grp.getgrnam('video').gr_gid)
    os.chmod(STATUS_DIR, 0o775)
    for name, (target, _) in FILES.items():
        write(target, source(name))
    steps = {'reload': run('/usr/bin/systemctl', 'daemon-reload').returncode,
             'enable': run('/usr/bin/systemctl', 'enable', '--now', 'raspberry-throttling-collect.timer').returncode,
             'first_run': run('/usr/bin/systemctl', 'start', 'raspberry-throttling-collect.service').returncode}
    return {'state': 'installed', 'steps': steps, 'status': status()}


def verify():
    assert os.geteuid() == 0
    data = status() or {}
    fresh = isinstance(data.get('collected_at'), (int, float)) and time.time() - data['collected_at'] <= 180
    timer = run('/usr/bin/systemctl', 'is-active', 'raspberry-throttling-collect.timer').stdout.strip()
    pins = all(t.exists() and sha(t.read_bytes()) == h for t, h in FILES.values())
    ok = fresh and timer == 'active' and pins and str(data.get('throttled_hex', '')).startswith('0x')
    return {'state': 'verified' if ok else 'not_verified', 'timer': timer, 'pins': pins, 'status': data}


def rollback():
    assert os.geteuid() == 0
    run('/usr/bin/systemctl', 'disable', '--now', 'raspberry-throttling-collect.timer')
    for target, digest in FILES.values():
        if target.exists() and sha(target.read_bytes()) == digest:
            target.unlink()
    (STATUS_DIR / 'status.json').unlink(missing_ok=True)
    run('/usr/bin/systemctl', 'daemon-reload')
    return {'state': 'rolled_back'}


if __name__ == '__main__':
    verb = sys.argv[1]
    try:
        print(json.dumps({'prepare': prepare, 'apply': apply, 'verify': verify, 'rollback': rollback}[verb]()))
    except Exception as exc:
        print(json.dumps({'state': 'stopped_inspect_no_retry', 'reason': str(exc)[:200]}))
        raise SystemExit(1)
