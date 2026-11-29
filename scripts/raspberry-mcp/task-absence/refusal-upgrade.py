"""Root operator: task-absence route v1 -> v2 (readable pre-intent create/send refusals).

Verbs: selftest (no Root, source only), prepare, apply, verify, rollback.
Compare-and-swap on the exact v1 bytes of task-absence-route.mjs; the previous bytes are
kept beside this file for rollback. No service is restarted: the frontend loads the route
on each new connection. One invocation per verb, never retried.
"""
import hashlib, json, os, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
TARGET = Path('/var/lib/raspberry-mcp/root/app/task-absence-route.mjs')
V1_SHA256 = 'ac7ce5db10154e8d7955d8d39d1e38e04acfb3134d625b9a488fb53ca7f12fb1'
V2_SHA256 = '554a4a9b6c83a33732b97548ab756d944efdcb523823b2dd368c8019be86f9b3'
SAVED = HERE / 'BEFORE-REFUSAL' / TARGET.name


def sha(body):
    return hashlib.sha256(body).hexdigest()


def need(ok, reason):
    if not ok:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def source():
    bundled = HERE / 'sources' / TARGET.name
    body = (bundled if bundled.is_file() else HERE / TARGET.name).read_bytes()
    need(sha(body) == V2_SHA256, 'source_hash_task_absence_route_v2')
    return body


def write(path, body):
    tmp = path.with_name('.' + path.name + '.refusal-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(body); handle.flush(); os.fsync(handle.fileno())
    os.chown(tmp, 0, 0); os.chmod(tmp, 0o644); os.replace(tmp, path)


def selftest():
    source()
    return {'state': 'source_matches', 'v2_sha256': V2_SHA256}


def prepare():
    need(os.geteuid() == 0, 'root_required')
    source()
    need(sha(TARGET.read_bytes()) == V1_SHA256, 'installed_route_not_v1')
    need(not SAVED.exists(), 'inspect_existing_backup_never_repeat')
    return {'state': 'prepared', 'before': V1_SHA256, 'after': V2_SHA256}


def apply():
    plan = prepare()
    body = source()
    SAVED.parent.mkdir(mode=0o700)
    SAVED.write_bytes(TARGET.read_bytes())
    need(sha(SAVED.read_bytes()) == V1_SHA256, 'backup_readback')
    write(TARGET, body)
    return dict(plan, state='applied' if sha(TARGET.read_bytes()) == V2_SHA256 else 'applied_readback_mismatch')


def verify():
    need(os.geteuid() == 0, 'root_required')
    return {'state': 'verified' if sha(TARGET.read_bytes()) == V2_SHA256 else 'not_verified'}


def rollback():
    need(os.geteuid() == 0, 'root_required')
    need(SAVED.is_file() and sha(SAVED.read_bytes()) == V1_SHA256, 'nothing_to_roll_back')
    need(sha(TARGET.read_bytes()) == V2_SHA256, 'installed_route_not_v2')
    write(TARGET, SAVED.read_bytes())
    return {'state': 'rolled_back_to_v1', 'restored': sha(TARGET.read_bytes()) == V1_SHA256}


if __name__ == '__main__':
    verb = sys.argv[1]
    actions = {'selftest': selftest, 'prepare': prepare, 'apply': apply, 'verify': verify, 'rollback': rollback}
    need(verb in actions, 'verb')
    print(json.dumps(actions[verb](), sort_keys=True))
