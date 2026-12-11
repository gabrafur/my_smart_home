"""Root operator: install the passive throttling collector (scripts/host-throttling/).

Verbs (one invocation each, no automatic retry): prepare, apply, upgrade, verify, rollback.
apply  installs collect.py and the two units only when none exists, creates the status directory
       (root:video 0775) and the dedicated locked system account, reloads systemd, enables the timer
       and runs the service once.
upgrade accepts the reviewed FAN or Projects collector under the previous DynamicUser unit. It takes
       separate before-images of the collector and service, keeps the timer, then reloads systemd.
       The next timer tick uses the static account so it can read the fixed systemd properties.
verify checks the installed hashes, loaded confinement, active timer and new FAN and Projects observations.
rollback compare-restores both reviewed before-images and reloads systemd. A fresh install is removed
       only with its own apply record. The locked account remains reserved after rollback.
"""
from datetime import datetime
import grp, hashlib, json, os, pwd, stat, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
LIB = Path('/usr/local/lib/raspberry-throttling')
UNITS = Path('/etc/systemd/system')
STATUS_DIR = Path('/mnt/data/docker/homeassistant/.throttling-status')
FILES = {'collect.py': (LIB / 'collect.py', 'c6a7673486dff166ded7863da0fa4d280dbafda7a322b458171c76c7aaf87a8d'),
         'raspberry-throttling-collect.service': (UNITS / 'raspberry-throttling-collect.service', '9c2d1b47909d06ce7d32df413900a27ac15e5ff351c285abe5a6f8b73d857074'),
         'raspberry-throttling-collect.timer': (UNITS / 'raspberry-throttling-collect.timer', '12c8b4d9a12ccbdb18b4ec3a97425b900e62c8ea53aaa6d7594b8edcd1bfc014')}

COLLECTOR = 'collect.py'
SERVICE = 'raspberry-throttling-collect.service'
TIMER = 'raspberry-throttling-collect.timer'
ACCOUNT = 'raspberry-throttling'
ACCOUNT_HOME = '/nonexistent'
ACCOUNT_SHELL = '/usr/sbin/nologin'
BASELINE_SHA256 = {
    COLLECTOR: {'1ef32934d0fad3ce1f7e3c1d5ec1c2a3ccd08f1aacbc7d88db28c5412f268efa',
                'c6a7673486dff166ded7863da0fa4d280dbafda7a322b458171c76c7aaf87a8d'},
    SERVICE: {'61bc231af5b46a47a6f52bf436076c4c0bd02c9cfde528fcf6a8c0fe04cf6873'},
}
BEFORE_IMAGES = {name: name + '.before-static-projects-mcp' for name in (COLLECTOR, SERVICE)}
FRESH_INSTALL_RECORD = COLLECTOR + '.fresh-install-static-projects-mcp'


def sha(b):
    return hashlib.sha256(b).hexdigest()


def source(name):
    body = (HERE / name).read_bytes()
    assert sha(body) == FILES[name][1], 'source_changed_' + name
    return body


def run(*a):
    return subprocess.run(list(a), capture_output=True, text=True, timeout=60)


def ensure_account():
    try:
        account = pwd.getpwnam(ACCOUNT)
    except KeyError:
        result = run('/usr/sbin/useradd', '--system', '--user-group', '--no-create-home', '--no-log-init',
                     '--home-dir', ACCOUNT_HOME, '--shell', ACCOUNT_SHELL, ACCOUNT)
        assert result.returncode == 0, 'create_collector_account_failed'
        account = pwd.getpwnam(ACCOUNT)
    group = grp.getgrnam(ACCOUNT)
    assert (0 < account.pw_uid < 1000 and account.pw_gid == group.gr_gid and 0 < group.gr_gid < 1000
            and account.pw_dir == ACCOUNT_HOME and account.pw_shell == ACCOUNT_SHELL
            and not (set(group.gr_mem) - {ACCOUNT})
            and set(os.getgrouplist(ACCOUNT, account.pw_gid)) == {account.pw_gid}), 'collector_account_identity_unexpected'
    check = run('/usr/bin/passwd', '-S', ACCOUNT)
    assert check.returncode == 0 and check.stdout.split()[:2] == [ACCOUNT, 'L'], 'collector_account_not_locked'


def reload_systemd():
    assert run('/usr/bin/systemctl', 'daemon-reload').returncode == 0, 'systemd_daemon_reload_failed'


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


def public_status(data):
    if data and isinstance(data.get('board_fan'), dict):
        return {**data, 'board_fan': {k: v for k, v in data['board_fan'].items() if not k.startswith('_')}}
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
    for name in FILES:
        source(name)
    ensure_account()
    write(HERE / FRESH_INSTALL_RECORD, FILES[COLLECTOR][1].encode('ascii'))
    LIB.mkdir(mode=0o755, exist_ok=True)
    STATUS_DIR.mkdir(mode=0o775, exist_ok=True)
    os.chown(STATUS_DIR, 0, grp.getgrnam('video').gr_gid)
    os.chmod(STATUS_DIR, 0o775)
    for name, (target, _) in FILES.items():
        write(target, source(name))
    reload_systemd()
    steps = {'reload': 0, 'enable': run('/usr/bin/systemctl', 'enable', '--now', TIMER).returncode,
             'first_run': run('/usr/bin/systemctl', 'start', SERVICE).returncode}
    return {'state': 'installed', 'steps': steps, 'status': public_status(status())}


def installed(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as handle:
        info = os.fstat(handle.fileno())
        assert (stat.S_ISREG(info.st_mode) and info.st_uid == info.st_gid == 0 and info.st_nlink == 1
                and stat.S_IMODE(info.st_mode) == 0o644 and 0 < info.st_size <= 65_536), 'unsafe_' + path.name
        body = handle.read(65_537)
        assert len(body) == info.st_size, 'read_changed_' + path.name
        return body


def replace(path, body, before_sha):
    tmp = path.with_name('.' + path.name + '.upgrade-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    try:
        with os.fdopen(fd, 'wb') as f:
            os.fchmod(f.fileno(), 0o644); f.write(body); f.flush(); os.fsync(f.fileno())
        os.chown(tmp, 0, 0)
        assert sha(installed(path)) == before_sha, 'compare_changed_' + path.name
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    assert installed(path) == body, 'readback_' + path.name


def apply_changes(images, expected):
    for name, body in images.items():
        target = FILES[name][0]
        assert sha(installed(target)) == expected[name], 'compare_changed_' + name
        if sha(body) != expected[name]:
            replace(target, body, expected[name])


def restore_previous():
    before = {name: installed(HERE / image) for name, image in BEFORE_IMAGES.items()}
    expected = {}
    for name, body in before.items():
        target, candidate_sha = FILES[name]
        before_sha = sha(body)
        assert before_sha in BASELINE_SHA256[name], 'before_image_changed_' + name
        expected[name] = sha(installed(target))
        assert expected[name] in (candidate_sha, before_sha), 'compare_changed_' + name
    assert sha(installed(FILES[TIMER][0])) == FILES[TIMER][1], 'installed_baseline_changed_' + TIMER
    apply_changes(before, expected)
    reload_systemd()


def upgrade():
    assert os.geteuid() == 0
    new = {name: source(name) for name in BEFORE_IMAGES}
    compile(new[COLLECTOR], COLLECTOR, 'exec')
    source(TIMER)
    before = {}
    for name, (target, digest) in FILES.items():
        body = installed(target)
        assert sha(body) in BASELINE_SHA256.get(name, {digest}), 'installed_baseline_changed_' + name
        if name in BEFORE_IMAGES:
            before[name] = body
    for name, body in before.items():
        image = HERE / BEFORE_IMAGES[name]
        if not os.path.lexists(image):
            write(image, body)
        assert installed(image) == body, 'before_image_changed_' + name
    ensure_account()
    apply_changes(new, {name: sha(body) for name, body in before.items()})
    reload_systemd()
    return {'state': 'pending_native_sample', 'collector_sha256': FILES[COLLECTOR][1], 'service_sha256': FILES[SERVICE][1]}


def static_unit_loaded():
    expected = {'User': ACCOUNT, 'Group': ACCOUNT, 'DynamicUser': 'no', 'RemoveIPC': 'yes', 'PrivateNetwork': 'yes'}
    result = run('/usr/bin/systemctl', '--system', 'show', *(f'--property={name}' for name in expected), SERVICE)
    return result.returncode == 0 and dict(line.split('=', 1) for line in result.stdout.splitlines() if '=' in line) == expected


def verify():
    assert os.geteuid() == 0
    data = status() or {}
    observed = data.get('board_fan', {})
    moment = observed.get('collected_at') if isinstance(observed, dict) else None
    fresh = type(moment) in (int, float) and 0 <= time.time() - moment <= 150
    projects = data.get('projects_mcp')
    try:
        projects_at = datetime.fromisoformat(projects['collected_at']).timestamp()
        projects_fresh = (0 <= time.time() - projects_at <= 150 and projects['coverage'] == 'systemd_units_only'
                          and projects['status'] in ('units_active', 'attention', 'partial')
                          and all(projects.get(role) in ('active', 'inactive', 'failed', 'activating', 'deactivating',
                                                        'reloading', 'maintenance', 'refreshing') for role in ('chatgpt', 'socket')))
    except (KeyError, TypeError, ValueError, OverflowError, OSError):
        projects_fresh = False
    timer = run('/usr/bin/systemctl', 'is-active', TIMER).stdout.strip()
    pins = all(t.exists() and sha(installed(t)) == h for t, h in FILES.values())
    loaded = static_unit_loaded()
    ok = fresh and projects_fresh and timer == 'active' and pins and loaded and str(data.get('throttled_hex', '')).startswith('0x')
    return {'state': 'verified' if ok else 'not_verified', 'timer': timer, 'pins': pins, 'static_unit_loaded': loaded,
            'status': public_status(data)}


def rollback():
    assert os.geteuid() == 0
    if any(os.path.lexists(HERE / image) for image in BEFORE_IMAGES.values()):
        restore_previous()
        return {'state': 'restored_previous_pending_native_sample'}
    assert os.path.lexists(HERE / FRESH_INSTALL_RECORD), 'missing_rollback_evidence'
    assert installed(HERE / FRESH_INSTALL_RECORD) == FILES[COLLECTOR][1].encode('ascii'), 'fresh_install_record_changed'
    run('/usr/bin/systemctl', 'disable', '--now', TIMER)
    for target, digest in FILES.values():
        if target.exists() and sha(target.read_bytes()) == digest:
            target.unlink()
    (STATUS_DIR / 'status.json').unlink(missing_ok=True)
    reload_systemd()
    return {'state': 'rolled_back'}


if __name__ == '__main__':
    verb = sys.argv[1]
    try:
        print(json.dumps({'prepare': prepare, 'apply': apply, 'upgrade': upgrade, 'verify': verify, 'rollback': rollback}[verb]()))
    except Exception as exc:
        print(json.dumps({'state': 'stopped_inspect_no_retry', 'reason': str(exc)[:200]}))
        raise SystemExit(1)
