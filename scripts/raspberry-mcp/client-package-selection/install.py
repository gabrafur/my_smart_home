"""Root-only installation of the reviewed owner selector fix and its source pins."""

import argparse
import importlib.util
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import time


CONFIG = Path('/etc/raspberry-maintenance')
PATHS = {
    'owner_admit': Path('/usr/local/lib/raspberry-maintenance/owner_admit.py'),
    'catalogue_manifest': CONFIG / 'catalogue-manifest.json',
    'bootstrap_manifest': CONFIG / 'bootstrap-manifest.json',
}
NATIVE = Path('/usr/local/lib/raspberry-maintenance-installer/native_binding.py')
REVIEW = Path(__file__).resolve().parent


def need(condition, error):
    if not condition:
        raise ValueError(error)


def read(path):
    for parent in path.parents:
        info = parent.lstat()
        need(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
             'unsealed_parent')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as handle:
        info = os.fstat(handle.fileno())
        need(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
             and not info.st_mode & 0o022 and 0 < info.st_size <= 1048576, 'unsealed_source')
        body = handle.read(1048577)
        need(len(body) == info.st_size, 'source_read_changed')
    return body


def load(path, source):
    spec = importlib.util.spec_from_loader(path.stem, loader=None)
    module = importlib.util.module_from_spec(spec)
    module.__file__ = str(path)
    exec(compile(source, str(path), 'exec'), module.__dict__)
    return module


def sync_directory(directory):
    descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def write_atomic(path, body, mode=0o600, gid=0):
    fd, temporary = tempfile.mkstemp(prefix='.client-package-selection-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as handle:
            os.fchmod(handle.fileno(), mode)
            os.fchown(handle.fileno(), 0, gid)
            handle.write(body)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        sync_directory(path.parent)
    finally:
        Path(temporary).unlink(missing_ok=True)


def transition(expected, desired, locks):
    attempted = []
    try:
        for key, path in PATHS.items():
            locks.verify()
            need(read(path) == expected[key], 'foreign_source_change')
            if expected[key] == desired[key]:
                continue
            info = path.stat()
            attempted.append(key)
            write_atomic(path, desired[key], stat.S_IMODE(info.st_mode), info.st_gid)
        need(all(read(path) == desired[key] for key, path in PATHS.items()), 'afterimage_mismatch')
    except (OSError, ValueError):
        for key in reversed(attempted):
            locks.verify()
            path = PATHS[key]
            current = read(path)
            if current == expected[key]:
                continue
            need(current == desired[key], 'unconfirmed_rollback_foreign_change')
            info = path.stat()
            write_atomic(path, expected[key], stat.S_IMODE(info.st_mode), info.st_gid)
        raise


def run(mode, expected_plan):
    need(os.geteuid() == 0 and sys.flags.isolated and sys.flags.no_site, 'isolated_root_required')
    read(Path(__file__).resolve())
    derive_path = REVIEW / 'derive.py'
    derive = load(derive_path, read(derive_path))
    before = {key: read(path) for key, path in PATHS.items()}
    bootstrap = json.loads(before['bootstrap_manifest'])
    need(bootstrap['expires_at'] < time.time(), 'bootstrap_authorization_still_live')
    enrollment_body = read(CONFIG / 'install-enrollment.json')
    enrollment = json.loads(enrollment_body)
    native_source = read(NATIVE)
    pin, = [row['after_sha256'] for row in bootstrap['files'] if row['slot'] == 'native_binding']
    need(derive.sha256(native_source) == pin, 'native_source_pin_changed')
    native = load(NATIVE, native_source)
    archive = REVIEW / 'before'
    with native.NativeLocks(enrollment['native']['locks']) as locks:
        need(read(CONFIG / 'install-enrollment.json') == enrollment_body, 'install_enrollment_changed')
        need(all(read(path) == before[key] for key, path in PATHS.items()), 'foreign_source_change')
        if mode in ('verify', 'rollback'):
            earlier = {key: read(archive / key) for key in PATHS}
            after = derive.derive(earlier)
            if mode == 'rollback':
                need(expected_plan == derive.sha256(derive.canonical({key: derive.sha256(value) for key, value in after.items()})),
                     'rollback_plan_mismatch')
                need(all(before[key] in (earlier[key], after[key]) for key in PATHS),
                     'unconfirmed_rollback_foreign_change')
                transition(before, earlier, locks)
            else:
                need(before == after, 'installed_revision_unconfirmed')
            return {'state': 'rolled_back' if mode == 'rollback' else 'verified'}
        after = derive.derive(before)
        plan = derive.sha256(derive.canonical({key: derive.sha256(value) for key, value in after.items()}))
        if mode == 'prepare':
            return {'state': 'prepared', 'plan_sha256': plan}
        need(expected_plan == plan, 'deployment_plan_mismatch')
        archive.mkdir(mode=0o700)
        for key, value in before.items():
            write_atomic(archive / key, value)
        transition(before, after, locks)
        return {'state': 'applied', 'plan_sha256': plan}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('prepare', 'apply', 'verify', 'rollback'))
    parser.add_argument('--plan-sha256')
    args = parser.parse_args()
    print(json.dumps(run(args.mode, args.plan_sha256)))
