"""Reconcile the sealed Node-RED reader after a verified Docker CLI upgrade.

The DietPi worker owns the daily maintenance lock. Direct maintenance must
take the same lock before running this Root-only entrypoint.
"""

import base64
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import subprocess
import sys
import tempfile
import time
import types


READER = Path('/usr/local/lib/raspberry-nodered-runtime-metadata')
ADMIN = Path('/usr/local/lib/raspberry-nodered-admin')
SYSTEMD = Path('/etc/systemd/system')
SERVICE = 'raspberry-nodered-runtime-metadata.service'
READER_SOCKET = Path('/run/raspberry-nodered-runtime-metadata/control.sock')
TARGETS = {
    'reader': (READER / 'reader.py', 0o644),
    'reader_policy': (READER / 'policy.json', 0o600),
    'reader_unit': (SYSTEMD / SERVICE, 0o644),
    'guard': (ADMIN / 'native_guard.py', 0o644),
    'admin_policy': (ADMIN / 'policy.json', 0o600),
    'admin_unit': (SYSTEMD / 'raspberry-nodered-admin@.service', 0o644),
}
SEALED_INPUT_MAX_BYTES = 1024 * 1024
# The journal holds the base64 beforeimages of all six inputs plus metadata.
JOURNAL_MAX_BYTES = len(TARGETS) * 4 * ((SEALED_INPUT_MAX_BYTES + 2) // 3) + 4096
STATE = Path('/var/lib/raspberry-nodered-docker-repin')
DOCKER = Path('/usr/bin/docker')
LOCKS = (
    Path('/tmp/my-smart-home-public-validation.lock'),
    Path('/var/lib/raspberry-mcp-operations/lock'),
    Path('/var/lib/raspberry-admin-executor/executor.lock'),
    Path('/var/lib/raspberry-mcp-operations/task-control/coordinator.lock'),
    Path('/run/raspberry-task-peer-attest.lock'),
)
# Only the retired task-peer attestor creates this /run lock, so it disappears at
# boot once its timer is disabled. A present lock is still taken and verified.
OPTIONAL_LOCKS = frozenset({Path('/run/raspberry-task-peer-attest.lock')})
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'}
DOCKER_PIN = re.compile(rb"^DOCKER_SHA='([0-9a-f]{64})'$", re.MULTILINE)


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def command(*argv):
    result = subprocess.run(argv, env=ENV, capture_output=True, timeout=45)
    require(result.returncode == 0, 'command_failed_' + Path(argv[0]).name)
    return result.stdout


def safe_parent(path):
    for parent in path.parents:
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == info.st_gid == 0
                and not info.st_mode & 0o022, 'unsafe_sealed_parent')


def sealed_read(path, mode, limit=SEALED_INPUT_MAX_BYTES):
    safe_parent(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == info.st_gid == 0
                and stat.S_IMODE(info.st_mode) == mode and info.st_nlink == 1
                and not os.listxattr(fd) and 0 < info.st_size <= limit, 'unsafe_sealed_file')
        data = stream.read(limit + 1)
        final = os.fstat(fd)
        require((info.st_size, info.st_mtime_ns, info.st_ctime_ns)
                == (final.st_size, final.st_mtime_ns, final.st_ctime_ns)
                and len(data) == info.st_size, 'sealed_file_changed')
        return data


def current_files():
    return {name: sealed_read(*target) for name, target in TARGETS.items()}


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def replace(path, body, mode):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.docker-repin-', delete=False) as stream:
        temporary = Path(stream.name)
        try:
            os.fchmod(stream.fileno(), mode)
            stream.write(body)
            stream.flush()
            os.fsync(stream.fileno())
            os.replace(temporary, path)
            sync_directory(path.parent)
        finally:
            temporary.unlink(missing_ok=True)


def locked(stack):
    for path in LOCKS:
        try:
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except FileNotFoundError:
            require(path in OPTIONAL_LOCKS, 'shared_lock_missing')
            continue
        stack.callback(os.close, fd)
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid in (0, 1001)
                and not info.st_mode & 0o002, 'unsafe_shared_lock')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(os.path.samestat(info, path.lstat()), 'shared_lock_replaced')


def docker_digest():
    return digest(sealed_read(DOCKER, 0o755, limit=134217728))


def matching_container(policy):
    result = command(str(DOCKER), '--host', 'unix:///run/docker.sock', 'inspect', '--type',
                     'container', '--format', '{{.Id}} {{.Image}} {{.State.Running}} '
                     '{{index .Config.Labels "com.docker.compose.project.config_files"}}', 'nodered')
    container, image, running, label = result.decode().split()
    require(container == policy['container_id'] and image == policy['image']
            and running == 'true', 'nodered_container_binding_changed')
    return container, label


def reload_reader():
    command('/usr/bin/systemctl', 'daemon-reload')
    command('/usr/bin/systemctl', 'restart', SERVICE)
    command('/usr/bin/systemctl', 'is-active', SERVICE)


def verify_reader(policy):
    nonce = secrets.token_hex(16)
    request = {'operation': 'observe_fixed_nodered', 'nonce': nonce}
    deadline = time.monotonic() + 5
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.settimeout(5)
        while True:
            try:
                connection.connect(str(READER_SOCKET))
                break
            except (FileNotFoundError, ConnectionRefusedError):
                require(time.monotonic() < deadline, 'metadata_reader_not_ready')
                time.sleep(0.15)
        connection.sendall(json.dumps(request).encode() + b'\n')
        with connection.makefile('rb') as stream:
            body = stream.readline(2049)
    require(0 < len(body) <= 2048 and body.endswith(b'\n'), 'metadata_reply_bound')
    observed = json.loads(body)
    require(type(observed) is dict and observed.get('nonce') == nonce and 'collection_error' in observed
            and observed['collection_error'] is None
            and observed.get('container_id') == policy['container_id']
            and observed.get('image') == policy['image'], 'metadata_reader_verification_failed')


def restore_pending(pending):
    data = json.loads(sealed_read(pending, 0o600, limit=JOURNAL_MAX_BYTES))
    before = {name: base64.b64decode(value, validate=True) for name, value in data['before'].items()}
    current = current_files()
    require(before.keys() == current.keys() == data['after'].keys() and all(
        current[name] == before[name] or digest(current[name]) == data['after'][name]
        for name in current), 'transaction_conflict')
    for name, (path, mode) in TARGETS.items():
        if current[name] != before[name]:
            require(sealed_read(path, mode) == current[name], 'rollback_target_changed')
            replace(path, before[name], mode)
    require(current_files() == before, 'rollback_readback_failed')
    reload_reader()
    os.replace(pending, pending.with_name('rolled_back.json'))
    sync_directory(pending.parent)


def reconcile():
    if all(not path.exists() and not path.is_symlink() for path, _ in TARGETS.values()):
        return 'not_installed'
    with contextlib.ExitStack() as stack:
        locked(stack)
        safe_parent(STATE)
        STATE.mkdir(mode=0o700, exist_ok=True)
        info = STATE.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == info.st_gid == 0
                and stat.S_IMODE(info.st_mode) == 0o700, 'unsafe_transaction_state')
        pending = sorted(STATE.glob('change-*/pending.json'))
        require(len(pending) <= 1, 'multiple_pending_transactions')
        if pending:
            restore_pending(pending[0])
        before = current_files()
        pins = DOCKER_PIN.findall(before['reader'])
        require(len(pins) == 1, 'docker_pin_missing_or_ambiguous')
        old = pins[0].decode()
        new = docker_digest()
        if old == new:
            return 'aligned'
        require(command('/usr/bin/dpkg-query', '-S', str(DOCKER)).strip() == b'docker-ce-cli: /usr/bin/docker'
                and command('/usr/bin/dpkg-query', '-W', '-f=${Status}', 'docker-ce-cli') == b'install ok installed'
                and not command('/usr/bin/dpkg', '-V', 'docker-ce-cli'), 'docker_cli_package_integrity_failed')
        policy = json.loads(before['reader_policy'])
        container, label = matching_container(policy)
        source = Path(__file__).resolve().with_name('derive.py')
        derive = types.ModuleType('sealed_node_red_derivation')
        exec(compile(sealed_read(source, 0o644), str(source), 'exec'), derive.__dict__)
        after = derive.derive(before, container, container, label, label, old, new)
        require(derive.derive(after, container, container, label, label, new, old) == before,
                'inverse_derivation_differed')
        for name in ('reader', 'guard'):
            compile(after[name], str(TARGETS[name][0]), 'exec')
        require(docker_digest() == new and matching_container(policy) == (container, label)
                and current_files() == before, 'binding_changed_before_apply')
        operation = Path(tempfile.mkdtemp(prefix='change-', dir=STATE))
        sync_directory(STATE)
        pending = operation / 'pending.json'
        record = {'created_at': int(time.time()), 'before': {
            name: base64.b64encode(data).decode() for name, data in before.items()},
            'after': {name: digest(data) for name, data in after.items()}}
        journal = json.dumps(record).encode()
        require(len(journal) <= JOURNAL_MAX_BYTES, 'transaction_journal_too_large')
        replace(pending, journal, 0o600)
        try:
            for name, (path, mode) in TARGETS.items():
                require(sealed_read(path, mode) == before[name], 'apply_target_changed')
                replace(path, after[name], mode)
            require(current_files() == after and docker_digest() == new
                    and matching_container(policy) == (container, label), 'apply_readback_failed')
            reload_reader()
            verify_reader(policy)
        except Exception:
            restore_pending(pending)
            raise
        os.replace(pending, operation / 'applied.json')
        sync_directory(operation)
        return 'repinned'


if __name__ == '__main__':
    try:
        require(os.geteuid() == 0 and len(sys.argv) == 1, 'fixed_root_entrypoint_required')
        print('nodered_docker_pin=' + reconcile(), flush=True)
    except BlockingIOError:
        print('nodered_docker_pin=deferred reason=shared_lock_busy', file=sys.stderr)
        sys.exit(75)
    except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as error:
        reason = str(error) if isinstance(error, ValueError) and re.fullmatch(r'[a-z0-9_-]+', str(error)) else type(error).__name__
        print('nodered_docker_pin=failed reason=' + reason, file=sys.stderr)
        sys.exit(70)
