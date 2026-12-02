#!/usr/bin/python3 -ISB
"""Root helper of the nightly codex-models stage (docs/CODEX_MODELOS.md).

Installed root-owned at /usr/local/sbin/smart-home-codex-model-reconcile and called through
`sudo -n` with no arguments. It moves the sealed maintenance profile to the newest Sol model
that the unprivileged stage resolved from the official Codex catalog, and only that:

* reads .local-state/codex-models/current.json (regular file of the repository user, not
  group/world writable, size-limited) and accepts only gpt-<major>[.<minor>]-sol with `high`
  reasoning, never a downgrade;
* refuses (exit 75, nothing written) while a resume receipt is not verified or the task
  coordinator holds its lock;
* rewrites, in order and atomically, the profile model of the repair policy, the component
  policy pin of that policy and the guard unit literal of the component policy, reads each
  one back and restores every original byte on any failure, then reloads systemd.

Output: one line `maintenance=<updated|current|refused|failed> model=<slug> reason=<code>`.
"""
import fcntl, hashlib, json, os, re, sqlite3, stat, subprocess, sys
from pathlib import Path

CATALOG = Path('/mnt/data/docker/.local-state/codex-models/current.json')
CATALOG_UID = 1001
REPAIR_POLICY = Path('/usr/local/lib/raspberry-repair-control/policy.json')
COMPONENT_POLICY = Path('/usr/local/lib/raspberry-component-repair/policy.json')
GUARD_UNIT = Path('/etc/systemd/system/raspberry-component-guard@.service')
RECEIPTS = Path('/var/lib/raspberry-mcp-operations/codex-control/jobs.sqlite3')
COORDINATOR_LOCK = Path('/var/lib/raspberry-mcp-operations/task-control/coordinator.lock')
SOL = re.compile(r'gpt-([1-9][0-9]{0,2})(?:\.([0-9]{1,3}))?-sol')


class Stop(Exception):
    def __init__(self, state, reason, status):
        super().__init__(reason)
        self.state, self.reason, self.status = state, reason, status


def version(slug):
    match = SOL.fullmatch(slug or '')
    if not match:
        raise Stop('refused', 'model_not_sol_category', 65)
    return int(match.group(1)), int(match.group(2) or 0)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def newest_sol():
    st = os.lstat(CATALOG)
    if not stat.S_ISREG(st.st_mode) or st.st_uid != CATALOG_UID or st.st_mode & 0o022 or st.st_size > 65536:
        raise Stop('refused', 'catalog_file_untrusted', 65)
    entry = json.loads(CATALOG.read_bytes()).get('newest', {}).get('sol') or {}
    slug = entry.get('slug')
    version(slug)
    if 'high' not in (entry.get('reasoning_levels') or []):
        raise Stop('refused', 'model_lacks_high_reasoning', 65)
    return slug


def receipts_verified():
    db = sqlite3.connect(f'file:{RECEIPTS}?mode=ro', uri=True, timeout=5)
    try:
        pending = db.execute("SELECT count(*) FROM repair_resume_receipts WHERE state!='verified'").fetchone()[0]
    finally:
        db.close()
    if pending:
        raise Stop('refused', 'resume_receipt_unverified', 75)


def write_atomic(path, data):
    st = os.stat(path)
    tmp = path.with_name('.' + path.name + '.codex-model-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, st.st_mode & 0o777)
    try:
        # os.open applies the caller's umask (sudo: 027). The repair policy reader requires the exact
        # original 0644, so a masked 0640 broke maintenance_capabilities and codex_repair_* (02/12/2026).
        os.fchmod(fd, st.st_mode & 0o777)
        with os.fdopen(fd, 'wb') as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.chown(tmp, st.st_uid, st.st_gid)
        os.replace(tmp, path)
    except BaseException:
        if tmp.exists():
            tmp.unlink()
        raise
    directory = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def replace_once(data, old, new, reason):
    if data.count(old) != 1:
        raise Stop('failed', reason, 70)
    return data.replace(old, new)


def reconcile():
    if os.geteuid() != 0:
        raise Stop('failed', 'not_root', 77)
    target = newest_sol()
    repair = REPAIR_POLICY.read_bytes()
    current = json.loads(repair)['resume_enrollment']['profile']['model']
    if version(target) <= version(current):
        return 'current', current, 'none'
    receipts_verified()
    lock = os.open(COORDINATOR_LOCK, os.O_RDWR | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Stop('refused', 'coordinator_busy', 75)
        receipts_verified()
        component = COMPONENT_POLICY.read_bytes()
        unit = GUARD_UNIT.read_bytes()
        if json.loads(component)['dependencies'].get(str(REPAIR_POLICY)) != sha(repair) or unit.count(sha(component).encode()) != 1:
            raise Stop('failed', 'custody_chain_drift', 70)
        new_repair = replace_once(repair, f'"model": "{current}"'.encode(), f'"model": "{target}"'.encode(), 'repair_policy_shape')
        new_component = replace_once(component, sha(repair).encode(), sha(new_repair).encode(), 'component_pin_shape')
        new_unit = replace_once(unit, sha(component).encode(), sha(new_component).encode(), 'guard_unit_shape')
        if json.loads(new_repair)['resume_enrollment']['profile']['model'] != target:
            raise Stop('failed', 'repair_policy_shape', 70)
        originals = [(REPAIR_POLICY, repair), (COMPONENT_POLICY, component), (GUARD_UNIT, unit)]
        try:
            for path, data in ((REPAIR_POLICY, new_repair), (COMPONENT_POLICY, new_component), (GUARD_UNIT, new_unit)):
                write_atomic(path, data)
                if path.read_bytes() != data:
                    raise Stop('failed', 'readback_mismatch', 70)
            subprocess.run(['/usr/bin/systemctl', 'daemon-reload'], check=True, timeout=60, capture_output=True)
        except BaseException:
            for path, data in originals:
                write_atomic(path, data)
            subprocess.run(['/usr/bin/systemctl', 'daemon-reload'], timeout=60, capture_output=True)
            raise
    finally:
        os.close(lock)
    return 'updated', target, 'none'


def main():
    if len(sys.argv) != 1:
        print('maintenance=failed model=unknown reason=usage')
        return 64
    try:
        state, model, reason = reconcile()
        print(f'maintenance={state} model={model} reason={reason}')
        return 0
    except Stop as stop:
        print(f'maintenance={stop.state} model=unknown reason={stop.reason}')
        return stop.status
    except Exception:
        print('maintenance=failed model=unknown reason=unexpected_error')
        return 70


if __name__ == '__main__':
    sys.exit(main())
