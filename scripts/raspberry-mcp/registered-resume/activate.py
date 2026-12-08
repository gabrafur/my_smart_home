"""Root operator entry point for the registered-task resume release."""
from contextlib import ExitStack, contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import stat
import subprocess
import sys
import tempfile

PACKAGE = Path(__file__).resolve().parent
TASK = Path('/usr/local/lib/raspberry-task-control')
FRONT = Path('/var/lib/raspberry-mcp/root/app/task-server.mjs')
V2 = TASK / 'task-policy-v2.json'
ENROLL = Path('/etc/raspberry-task-control/peer-attestor-enrollment.json')
PROOF = TASK / 'task-peer-v2.json'
REPAIR = TASK.parent / 'raspberry-repair-control/policy.json'
COMPONENT = TASK.parent / 'raspberry-component-repair/policy.json'
GUARD = Path('/etc/systemd/system/raspberry-component-guard@.service')
STATE = Path('/var/lib/raspberry-mcp-operations')
MODULES = tuple(TASK / name for name in ('task_control.py', 'task_list.py', 'task_store.py', 'task_rpc.cjs'))
SOURCES = (*MODULES, FRONT)
TARGETS = (*SOURCES, V2, ENROLL, REPAIR, COMPONENT, GUARD)
PEER_LOCK = Path('/run/raspberry-task-peer-attest.lock')


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(body):
    return hashlib.sha256(body).hexdigest()


def sealed(path, mode):
    require(path.resolve() == path, 'unexpected_path')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        st = os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid == st.st_gid == 0 and st.st_nlink == 1
                and stat.S_IMODE(st.st_mode) == mode and 0 < st.st_size <= 1048576, 'unsealed_' + path.name)
        body = stream.read(1048577)
        require(len(body) == st.st_size, 'read_changed')
        return body


def mode(path):
    return 0o600 if path == ENROLL else 0o644


def write(path, body, perm, expected=None):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as output:
        tmp = Path(output.name)
        try:
            os.fchmod(output.fileno(), perm)
            output.write(body)
            output.flush()
            os.fsync(output.fileno())
            if expected is None:
                os.link(tmp, path)  # do not overwrite a previous receipt
            else:
                require(sealed(path, perm) == expected, 'cas_changed_' + path.name)
                os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)
    fd = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


@contextmanager
def locked(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        require(stat.S_ISREG(os.fstat(fd).st_mode), 'invalid_lock')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def attestor(verb):
    result = subprocess.run(['/usr/bin/python3', '-I', '-S', '-B',
                             str(TASK / 'task_peer_attest_native.py'), verb],
                            capture_output=True, timeout=15, check=True)
    return json.loads(result.stdout)


def repin(policy, section, pairs):
    for key, before, after in pairs:
        require(policy[section][key] == digest(before), 'dependency_changed')
        policy[section][key] = digest(after)


def encode(value):
    return (json.dumps(value, sort_keys=True, indent=2) + '\n').encode()


def plan():
    require(not (PACKAGE / 'plan.json').exists(), 'plan_exists')
    before = {path: sealed(path, mode(path)) for path in TARGETS}
    proof = sealed(PROOF, mode(PROOF))
    require(attestor('preflight')['proof_sha256'] == digest(proof), 'peer_not_current')
    refs = json.loads(sealed(PACKAGE / 'SOURCE-MAP.json', 0o600))['files']
    after = {}
    for path in SOURCES:
        entry = refs[('frontend/' if path == FRONT else 'task-control/') + path.name]
        body = sealed(PACKAGE / path.name, 0o600)
        require(str(path) == entry['source'] and digest(before[path]) == entry['source_sha256']
                and digest(body) == entry['prepared_native_sha256'], 'source_pin_changed_' + path.name)
        after[path] = body
    # Each policy is derived from the live bytes. Only these existing hash slots change.
    for policy, deps in ((V2, (FRONT,)), (REPAIR, (FRONT, MODULES[0], MODULES[2], MODULES[3])),
                         (COMPONENT, (MODULES[0], MODULES[2], REPAIR))):
        data = json.loads(before[policy])
        if policy == V2:
            repin(data, 'source_hashes', [(p.name, before[p], after[p]) for p in MODULES])
        repin(data, 'dependencies', [(str(p), before[p], after[p]) for p in deps])
        after[policy] = encode(data)
    enrollment = json.loads(before[ENROLL])
    require(enrollment['policy_sha256'] == json.loads(proof)['policy_sha256'] == digest(before[V2]),
            'enrollment_not_current')
    enrollment['policy_sha256'] = digest(after[V2])
    after[ENROLL] = encode(enrollment)
    old_pin = digest(before[COMPONENT]).encode()
    require(before[GUARD].count(old_pin) == 1, 'guard_pin_changed')
    after[GUARD] = before[GUARD].replace(old_pin, digest(after[COMPONENT]).encode())
    manifest = {}
    for i, path in enumerate(TARGETS):
        for label, image in (('before', before[path]), ('after', after[path])):
            write(PACKAGE / f'{i}.{label}', image, 0o600)
        manifest[str(path)] = [digest(before[path]), digest(after[path])]
    write(PACKAGE / 'peer.before', proof, 0o600)
    write(PACKAGE / 'plan.json', encode(manifest), 0o600)


def snapshots():
    manifest = json.loads(sealed(PACKAGE / 'plan.json', 0o600))
    require(set(manifest) == set(map(str, TARGETS)), 'plan_targets_changed')
    images = {}
    for i, path in enumerate(TARGETS):
        pair = tuple(sealed(PACKAGE / f'{i}.{side}', 0o600) for side in ('before', 'after'))
        require([digest(b) for b in pair] == manifest[str(path)], 'plan_bytes_changed')
        images[path] = pair
    return images


def peer_bytes(images, side):
    old = sealed(PACKAGE / 'peer.before', 0o600)
    proof = json.loads(old)
    proof['policy_sha256'] = digest(images[V2][side])
    return proof


def verify(images, side):
    require(all(sealed(p, mode(p)) == pair[side] for p, pair in images.items()), 'readback_changed')
    current = sealed(PROOF, mode(PROOF))
    require(json.loads(current) == peer_bytes(images, side) and
            attestor('preflight')['proof_sha256'] == digest(current), 'peer_readback_changed')


def change(images, rollback):
    phase = 'rollback' if rollback else 'apply'
    side = 0 if rollback else 1
    require(not rollback or (PACKAGE / 'apply.intent').exists(), 'no_apply_intent')
    with locked(PEER_LOCK):
        current = {p: sealed(p, mode(p)) for p in images}
        require(all(body in images[p] if rollback else body == images[p][0] for p, body in current.items()),
                'release_precondition_changed')
        peer = json.loads(sealed(PROOF, mode(PROOF)))
        require(peer == peer_bytes(images, 0) or rollback and peer == peer_bytes(images, 1), 'different_peer')
        write(PACKAGE / (phase + '.intent'), encode({'phase': phase, 'automatic_retry': False}), 0o600)
        for path, pair in images.items():
            if current[path] != pair[side]:
                write(path, pair[side], mode(path), current[path])
    subprocess.run(['/usr/bin/systemctl', 'daemon-reload'], check=True, timeout=20)
    if rollback:
        prior = sealed(PACKAGE / 'peer.before', 0o600)
        require(attestor('preflight')['proof_sha256'] == digest(prior), 'original_peer_unconfirmed')
        with locked(PEER_LOCK):
            current = sealed(PROOF, mode(PROOF))
            require(json.loads(current) in (peer_bytes(images, 0), peer_bytes(images, 1)), 'different_peer')
            if current != prior:
                write(PROOF, prior, mode(PROOF), current)
    else:
        attestor('attest')
    verify(images, side)
    write(PACKAGE / (phase + '.verified'), encode({'phase': phase, 'readback': True}), 0o600)


def run(verb):
    require(os.geteuid() == 0 and PACKAGE.parent == Path('/root') and
            PACKAGE.stat().st_uid == 0 and stat.S_IMODE(PACKAGE.stat().st_mode) == 0o700,
            'root_private_package_required')
    require(verb in ('plan', 'apply', 'verify', 'rollback'), 'unknown_operation')
    with ExitStack() as locks:
        for path in (Path('/mnt/data/docker/.daily-maintenance.lock'), STATE / 'lock', STATE / 'task-control/coordinator.lock'):
            locks.enter_context(locked(path))
        if verb in ('apply', 'rollback'):
            db = sqlite3.connect((STATE / 'task-control/jobs.sqlite3').as_uri() + '?mode=ro', uri=True)
            try:
                require(not db.execute("SELECT 1 FROM sends WHERE state IN "
                        "('send_intent','send_unknown','accepted','inProgress','outcome_unknown') LIMIT 1").fetchone(),
                        'observe_pending_send_before_release')
            finally:
                db.close()
        if verb == 'plan':
            plan()
        elif verb == 'verify':
            verify(snapshots(), 0 if (PACKAGE / 'rollback.verified').exists() else 1)
        else:
            change(snapshots(), verb == 'rollback')
    return {'phase': verb, 'verified': True, 'service_restarts': 0}


if __name__ == '__main__':
    try:
        print(json.dumps(run(sys.argv[1])))
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        print(json.dumps({'state': 'blocked', 'reason': str(exc) if isinstance(exc, ValueError)
                          else type(exc).__name__, 'automatic_retry': False}))
        raise SystemExit(1)
