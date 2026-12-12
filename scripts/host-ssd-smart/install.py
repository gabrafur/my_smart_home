"""Root operator: install the read-only system SSD health collector (scripts/host-ssd-smart/).

Verbs (one invocation each, no automatic retry): prepare, apply, verify, rollback.
prepare  read-only: sources match the pinned hashes, smartmontools present, smartd not active, nothing installed.
apply    installs collect.py and the two units (none may exist), reloads systemd, runs the service once
         and enables the timer (every 5 minutes). Nothing else is restarted.
verify   installed hashes, loaded confinement (only CAP_SYS_RAWIO, /dev/sda, no network), active timer,
         and a fresh `ok` attempt in the output file with no identifier in it.
rollback disables the timer and removes the three files and the output file; restores nothing else.
"""
import hashlib, json, os, subprocess, sys, time
from pathlib import Path

REPO = Path('/mnt/data/docker/scripts/host-ssd-smart')
LIB = Path('/usr/local/lib/raspberry-ssd-smart')
UNITS = Path('/etc/systemd/system')
OUTPUT = Path('/mnt/data/docker/homeassistant/.throttling-status/ssd_smart.json')
SERVICE = 'raspberry-ssd-smart.service'
TIMER = 'raspberry-ssd-smart.timer'
FILES = {'collect.py': (LIB / 'collect.py', '5a4548fa4dc83771203fad10792d88e9ecc8f67619fc7b2e5e11e74a60404e75'),
         SERVICE: (UNITS / SERVICE, '9acf5073d7bba6137870d8e99cca4bbbf2c5d67cc57d7315c78b5b7e4ea8af20'),
         TIMER: (UNITS / TIMER, 'bf27d1a50d526e2424bb42a1ff6e603640513a0a533a07502df2bcf31a4286b9')}


def sha(body):
    return hashlib.sha256(body).hexdigest()


def need(ok, reason):
    if not ok:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def run(*args):
    return subprocess.run(list(args), capture_output=True, text=True, timeout=60)


def source(name):
    body = (REPO / name).read_bytes()
    need(sha(body) == FILES[name][1], 'source_hash_' + name.replace('.', '_').replace('-', '_'))
    return body


def write(path, body):
    tmp = path.with_name('.' + path.name + '.ssd-smart-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(body); handle.flush(); os.fchown(handle.fileno(), 0, 0); os.fchmod(handle.fileno(), 0o644)
        os.fsync(handle.fileno())
    os.link(tmp, path)  # fails if the target appeared meanwhile
    tmp.unlink()


def show(unit, *properties):
    out = run('/usr/bin/systemctl', 'show', unit, *('-p' + p for p in properties)).stdout
    return dict(line.split('=', 1) for line in out.splitlines() if '=' in line)


def output():
    try:
        return json.loads(OUTPUT.read_text())
    except (OSError, ValueError):
        return None


def prepare():
    need(os.geteuid() == 0, 'root_required')
    for name, (path, _) in FILES.items():
        source(name)
        need(not os.path.lexists(path), 'already_installed_' + name.replace('.', '_').replace('-', '_'))
    need(os.access('/usr/sbin/smartctl', os.X_OK), 'smartctl_missing')
    need(run('/usr/bin/systemctl', 'is-active', 'smartmontools.service').stdout.strip() != 'active', 'smartd_active_inspect')
    need(OUTPUT.parent.is_dir(), 'status_dir_missing')
    return {'state': 'prepared', 'files': {name: value[1] for name, value in FILES.items()},
            'output_present': OUTPUT.exists()}


def apply():
    plan = prepare()
    created = []
    try:
        LIB.mkdir(mode=0o755, exist_ok=True)
        for name, (path, _) in FILES.items():
            write(path, source(name)); created.append(name)
        need(run('/usr/bin/systemctl', 'daemon-reload').returncode == 0, 'daemon_reload_failed')
        first = run('/usr/bin/systemctl', 'start', SERVICE)
        need(run('/usr/bin/systemctl', 'enable', '--now', TIMER).returncode == 0, 'timer_enable_failed')
    except BaseException:
        rollback()
        raise
    return dict(plan, state='applied', created=created, first_run_exit=first.returncode,
                first_run_stderr=first.stderr[-300:], attempt=(output() or {}).get('attempt'))


def verify():
    need(os.geteuid() == 0, 'root_required')
    files = {name: path.is_file() and sha(path.read_bytes()) == digest for name, (path, digest) in FILES.items()}
    unit = show(SERVICE, 'CapabilityBoundingSet', 'DeviceAllow', 'PrivateNetwork', 'NoNewPrivileges',
                'ProtectSystem', 'Result', 'ExecMainStatus')
    timer = show(TIMER, 'ActiveState', 'UnitFileState')
    data = output() or {}
    attempt = data.get('attempt') or {}
    sample = data.get('sample') or {}
    text = OUTPUT.read_text() if OUTPUT.exists() else ''
    clean = not any(word in text.lower() for word in ('serial', 'eui64', 'wwn', 'nguid'))
    fresh = type(attempt.get('at')) in (int, float) and 0 <= time.time() - attempt['at'] <= 420
    confined = (unit.get('CapabilityBoundingSet') == 'cap_sys_rawio' and unit.get('PrivateNetwork') == 'yes'
                and unit.get('NoNewPrivileges') == 'yes' and unit.get('ProtectSystem') == 'strict'
                and '/dev/sda rw' in unit.get('DeviceAllow', ''))
    ok = (all(files.values()) and confined and timer.get('ActiveState') == 'active' and attempt.get('status') == 'ok'
          and fresh and clean and sample.get('measured_at') is not None)
    return {'state': 'verified' if ok else 'not_verified', 'files': files, 'confined': confined, 'unit': unit,
            'timer': timer, 'attempt': attempt, 'identifier_free': clean, 'fresh': fresh,
            'sample': {key: sample.get(key) for key in ('measured_at', 'temperature_c', 'smart_passed', 'critical_warning',
                                                       'percentage_used', 'available_spare', 'media_errors')}}


def rollback():
    need(os.geteuid() == 0, 'root_required')
    if (UNITS / TIMER).exists():
        run('/usr/bin/systemctl', 'disable', '--now', TIMER)
    run('/usr/bin/systemctl', 'stop', SERVICE)
    removed = []
    for name, (path, _) in FILES.items():
        if path.is_file() and not path.is_symlink():
            path.unlink(); removed.append(name)
    if LIB.is_dir() and not any(LIB.iterdir()):
        LIB.rmdir()
    if OUTPUT.is_file():
        OUTPUT.unlink(); removed.append('ssd_smart.json')
    run('/usr/bin/systemctl', 'daemon-reload')
    return {'state': 'rolled_back', 'removed': removed}


if __name__ == '__main__':
    verb = sys.argv[1] if len(sys.argv) > 1 else ''
    actions = {'prepare': prepare, 'apply': apply, 'verify': verify, 'rollback': rollback}
    need(verb in actions, 'verb')
    print(json.dumps(actions[verb](), sort_keys=True))
