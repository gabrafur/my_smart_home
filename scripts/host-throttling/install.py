"""Root operator: install the passive throttling collector (scripts/host-throttling/).

Verbs (one invocation each, no automatic retry): prepare, apply, upgrade, verify, rollback.
apply  installs collect.py and the two units only when none exists, creates the status directory
       (root:video 0775, the DynamicUser has only the video group), reloads systemd, enables the timer and
       runs the service once. Nothing else on the host changes.
upgrade (10/12/2026, PMIC and system disk kernel events) replaces collect.py and the service unit only
       while both still carry the 03/12/2026 hashes, keeps their before-images next to this operator,
       reloads systemd and runs the service once; if the new status file is not fresh schema 2, it
       restores both before-images, reloads and runs the old collector again.
verify the status file is fresh and well formed and the timer is active.
rollback after an upgrade restores the before-images; otherwise disables the timer and removes the
       files it installed (the status directory stays empty).
"""
import grp, hashlib, json, os, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
LIB = Path('/usr/local/lib/raspberry-throttling')
UNITS = Path('/etc/systemd/system')
STATUS_DIR = Path('/mnt/data/docker/homeassistant/.throttling-status')
FILES = {'collect.py': (LIB / 'collect.py', 'c3fcfeb05d33d28f1683e06b250064a1b1741d1c6662b1cca74f9998eefa0d67'),
         'raspberry-throttling-collect.service': (UNITS / 'raspberry-throttling-collect.service', '61bc231af5b46a47a6f52bf436076c4c0bd02c9cfde528fcf6a8c0fe04cf6873'),
         'raspberry-throttling-collect.timer': (UNITS / 'raspberry-throttling-collect.timer', '12c8b4d9a12ccbdb18b4ec3a97425b900e62c8ea53aaa6d7594b8edcd1bfc014')}

# Installed on 03/12/2026; upgrade replaces exactly these.
PREVIOUS = {'collect.py': '82f243e8279859e950ca2289907a55046f78fb75dfaff483a8a89a4497ad92f6',
            'raspberry-throttling-collect.service': '7a3990fe9770de19bcdbd6f53b155c625781394d8a6b8964da323d38b6efae36'}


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


def replace(path, body):
    tmp = path.with_name('.' + path.name + '.upgrade-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    try:
        with os.fdopen(fd, 'wb') as f:
            os.fchmod(f.fileno(), 0o644); f.write(body); f.flush(); os.fsync(f.fileno())
        os.chown(tmp, 0, 0)
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    assert path.read_bytes() == body, 'readback_' + path.name


def restore_previous():
    for name in PREVIOUS:
        before = (HERE / (name + '.before')).read_bytes()
        assert sha(before) == PREVIOUS[name], 'before_image_changed_' + name
        replace(FILES[name][0], before)
    run('/usr/bin/systemctl', 'daemon-reload')
    run('/usr/bin/systemctl', 'start', 'raspberry-throttling-collect.service')


def upgrade():
    assert os.geteuid() == 0
    new = {name: source(name) for name in PREVIOUS}
    for name, digest in PREVIOUS.items():
        live = FILES[name][0].read_bytes()
        assert sha(live) == digest, 'live_not_previous_' + name
        image = HERE / (name + '.before')
        if not image.exists():
            image.write_bytes(live)
    started = time.time()
    try:
        for name, body in new.items():
            replace(FILES[name][0], body)
        steps = {'reload': run('/usr/bin/systemctl', 'daemon-reload').returncode,
                 'run': run('/usr/bin/systemctl', 'start', 'raspberry-throttling-collect.service').returncode}
        data = status() or {}
        ok = steps == {'reload': 0, 'run': 0} and data.get('schema') == 2 and data.get('collected_at', 0) >= started - 1
        assert ok, 'new_collector_not_verified'
    except Exception as error:
        restore_previous()
        return {'state': 'restored_previous', 'reason': str(error)[:200], 'status': status()}
    return {'state': 'upgraded', 'steps': steps, 'status': data}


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
    if all((HERE / (name + '.before')).exists() for name in PREVIOUS):
        restore_previous()
        return {'state': 'restored_previous', 'status': status()}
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
        print(json.dumps({'prepare': prepare, 'apply': apply, 'upgrade': upgrade, 'verify': verify, 'rollback': rollback}[verb]()))
    except Exception as exc:
        print(json.dumps({'state': 'stopped_inspect_no_retry', 'reason': str(exc)[:200]}))
        raise SystemExit(1)
