"""Root operator for the reviewed eleven-file iCloud candidate extension.

Verbs: prepare, apply, verify, rollback, status. Only the pinned inventory is
accepted (`ICLOUD_REVIEW_FILES`, the same digest the native enrollment patch
checks). Every write is compare-and-swap on the reviewed before hash. The
deploy program manifest read at daemon startup (`installed-files.json`) is
derived from the same inventory. The activation contract is never written:
sealing a new contract and its interface approval stay separate.

Prepare is read-only. It refuses with a specific, static reason when:
  * a destination differs from its before hash (or an addition already exists);
  * the deploy journal has an unresolved operation under the coordinator's own
    `pending_count()` rule (sealed correction link and immutable audit);
  * another sealed Root policy pins a destination at its before hash. Such a pin
    belongs to a separate approval chain and is never rewritten here.
"""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import stat
import sys
import tempfile
import time
import types

ICLOUD_REVIEW_KIND = 'icloud_candidate_review_v1'
ICLOUD_REVIEW_FILES = 'e26bcac3a93b200cd2b379a04cac659f6e2a0eb0decba66def36546c946dbe5a'
MAXIMUM_BYTES = 65079
DEPLOY = '/usr/local/lib/raspberry-mcp-deploy'
MCP = '/usr/local/lib/raspberry-mcp'
DESTINATIONS = {
    'icloud_frontend': '/var/lib/raspberry-mcp/root/app/durable-server.mjs',
    'icloud_daemon': DEPLOY + '/deploy_daemon.py',
    'icloud_runtime': DEPLOY + '/fixed_runtime.py',
    'icloud_peer_contract': DEPLOY + '/privilege_contract.py',
    'icloud_proof_contract': DEPLOY + '/proof_contract.py',
    'icloud_baseline': DEPLOY + '/release/review-baseline.json',
    'icloud_preview_pins': DEPLOY + '/release/waiting-review.json',
    'icloud_root_preview': DEPLOY + '/review_preview.py',
    'icloud_jobs': MCP + '/durable_jobs.py',
    'icloud_registration': MCP + '/icloud_candidate.py',
    'icloud_client': MCP + '/mcp_deploy_client.py',
}
MANIFEST = DEPLOY + '/installed-files.json'
CONTRACT = DEPLOY + '/release/activation.json'
JOURNAL = '/var/lib/raspberry-mcp-deploy/journal.sqlite3'
# Sealed Root policies whose `dependencies` maps pin program hashes. A pin on a
# destination is a separate approval chain (task, repair and continuity anchor).
EXTERNAL_PINS = ('/usr/local/lib/raspberry-task-control/policy.json',
                 '/usr/local/lib/raspberry-repair-control/policy.json',
                 '/usr/local/lib/raspberry-component-repair/policy.json')
STATE = Path('/var/lib/raspberry-icloud-review-install')
LIMIT = 1048576


class Refused(Exception):
    pass


def need(ok, reason):
    if not ok:
        raise Refused(reason)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':')).encode()


class Host:
    """Filesystem boundary. Tests pass a temporary root; production uses '/'."""

    def __init__(self, root='/', state=STATE, journal=None, runtime=False):
        self.root, self.state, self.runtime = Path(root), Path(state), runtime
        self.journal_path = journal if journal is not None else self.path(JOURNAL)

    def path(self, name):
        return self.root / name.lstrip('/')

    def read(self, name):
        p = self.path(name)
        try:
            fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except FileNotFoundError:
            return None
        with os.fdopen(fd, 'rb') as h:
            info = os.fstat(h.fileno())
            need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= LIMIT,
                 'destination_metadata_refused')
            if self.runtime:
                need(info.st_uid == 0 and not info.st_mode & 0o022, 'destination_metadata_refused')
            return h.read(LIMIT + 1)

    def write(self, name, body):
        p = self.path(name)
        need(p.parent.is_dir() and not p.parent.is_symlink(), 'destination_parent_not_enrolled')
        previous = p.lstat() if os.path.lexists(p) else None
        need(previous is None or stat.S_ISREG(previous.st_mode), 'unsafe_destination_type')
        mode = stat.S_IMODE(previous.st_mode) if previous else 0o644
        fd, tmp = tempfile.mkstemp(prefix='.icloud-review-', dir=p.parent)
        try:
            with os.fdopen(fd, 'wb') as h:
                h.write(body)
                h.flush()
                os.fsync(h.fileno())
            os.chmod(tmp, mode)
            if self.runtime:
                os.chown(tmp, previous.st_uid if previous else 0, previous.st_gid if previous else 0)
            os.replace(tmp, p)
            d = os.open(p.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(d)
            finally:
                os.close(d)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)

    def remove(self, name):
        os.unlink(self.path(name))

    def receipt(self, value=None):
        p = self.state / 'receipt.json'
        if value is None:
            return json.loads(p.read_bytes()) if p.exists() else None
        fd, tmp = tempfile.mkstemp(prefix='.receipt-', dir=self.state)
        with os.fdopen(fd, 'wb') as h:
            h.write(canonical(value))
            h.flush()
            os.fsync(h.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, p)
        return value


def validate_package(p, now):
    """Same record rules as validate_catalogue_record, plus this route's clock."""
    fields = {'package_id', 'manifest_sha256', 'kind', 'files', 'expires_at',
              'maximum_bytes', 'required_gate', 'legacy_manifest_sha256'}
    need(isinstance(p, dict) and set(p) == fields and p['kind'] == ICLOUD_REVIEW_KIND, 'package_schema_refused')
    need(p['required_gate'] == 'root_native_installation_v1' and p['legacy_manifest_sha256'] is None,
         'package_binding_refused')
    need(p['maximum_bytes'] == MAXIMUM_BYTES, 'package_limit_refused')
    need(type(p['files']) is list and len(p['files']) == 11, 'package_files_refused')
    need(sha(canonical(p['files'])) == ICLOUD_REVIEW_FILES, 'icloud_review_inventory_changed')
    need(p['package_id'] == ICLOUD_REVIEW_FILES[:32], 'icloud_review_id_changed')
    manifest = {k: p[k] for k in ('package_id', 'kind', 'files', 'expires_at')}
    need(p['manifest_sha256'] == sha(canonical(manifest)), 'package_digest_refused')
    need(type(p['expires_at']) in (int, float) and now < p['expires_at'], 'package_admission_expired')
    need({r['slot'] for r in p['files']} == set(DESTINATIONS), 'package_slot_scope_changed')
    return p


def load_request(folder, now):
    folder = Path(folder)
    p = validate_package(json.loads((folder / 'package.json').read_bytes()), now)
    rollback = json.loads((folder / 'rollback.json').read_bytes())
    need(rollback.get('from_manifest_sha256') == p['manifest_sha256'], 'rollback_binding_changed')
    restore = {r['slot']: r for r in rollback['files']}
    blobs, total = {}, 0
    for row in p['files']:
        r = restore.get(row['slot'])
        need(r is not None and r['before_sha256'] == row['before_sha256'] and r['after_sha256'] == row['after_sha256']
             and r['restore'] == ('remove_if_hash_matches' if row['before_sha256'] is None else 'restore_verified_before_bytes'),
             'rollback_binding_changed')
        body = (folder / (row['slot'] + '.blob')).read_bytes()
        need(sha(body) == row['after_sha256'], 'sealed_payload_changed')
        total += len(body)
        blobs[row['slot']] = body
    need(total <= p['maximum_bytes'], 'package_byte_budget_exceeded')
    return p, blobs


def derived_manifest(raw, p):
    """Startup inventory with exactly the reviewed deploy-program entries moved."""
    installed = json.loads(raw)
    for row in p['files']:
        dest = DESTINATIONS[row['slot']]
        if dest.startswith(DEPLOY + '/'):
            rel = dest[len(DEPLOY) + 1:]
            need(installed.get(rel) == row['before_sha256'], 'startup_manifest_differs_from_package')
            installed[rel] = row['after_sha256']
    return json.dumps(installed, separators=(',', ':')).encode()


def pending_operations(host):
    """Coordinator.pending_count() on a read-only journal and the sealed contract."""
    sys.path.insert(0, str(host.path(DEPLOY)))
    try:
        import coordinator
    finally:
        sys.path.pop(0)
    manifest = json.loads(host.read(CONTRACT))
    if not os.path.exists(host.journal_path):
        return 0
    db = sqlite3.connect('file:%s?mode=ro' % host.journal_path, uri=True)
    try:
        engine = types.SimpleNamespace(manifest=manifest, db=db, fixture=False,
                                       revision=coordinator.sha(coordinator.canonical(manifest)))
        engine.enabled = lambda: False
        for name in ('row', 'status', 'historical_status'):
            setattr(engine, name, getattr(coordinator.Coordinator, name).__get__(engine))
        return coordinator.Coordinator.pending_count(engine)
    finally:
        db.close()


def external_pins(host, p):
    """Sealed policies that pin a destination at its current hash."""
    found = []
    for policy in EXTERNAL_PINS:
        raw = host.read(policy)
        if raw is None:
            continue
        deps = json.loads(raw).get('dependencies') or {}
        for row in p['files']:
            dest = DESTINATIONS[row['slot']]
            if row['before_sha256'] is not None and deps.get(dest) == row['before_sha256']:
                found.append({'policy': policy, 'slot': row['slot']})
    return found


def prepare(host, request, now, allowed_pins=frozenset()):
    """`allowed_pins` holds (policy, slot) pairs a caller re-pins in the same transaction."""
    p, blobs = load_request(request, now)
    before = {}
    for row in p['files']:
        current = host.read(DESTINATIONS[row['slot']])
        need((None if current is None else sha(current)) == row['before_sha256'], 'before_CAS_changed')
        before[row['slot']] = current
    manifest_raw = host.read(MANIFEST)
    need(manifest_raw is not None, 'startup_manifest_missing')
    manifest_after = derived_manifest(manifest_raw, p)
    pins = [pin for pin in external_pins(host, p) if (pin['policy'], pin['slot']) not in allowed_pins]
    if pins:
        raise Refused('sealed_dependency_pin_requires_separate_approval', pins)
    need(pending_operations(host) == 0, 'unresolved_deploy_operation')
    plan = {'state': 'prepared', 'package_id': p['package_id'], 'manifest_sha256': p['manifest_sha256'],
            'startup_manifest': {'before': sha(manifest_raw), 'after': sha(manifest_after)},
            'contract_sha256': sha(host.read(CONTRACT)), 'writes': 0, 'automatic_retry': False}
    return p, blobs, before, manifest_raw, manifest_after, plan


def apply(host, request, now):
    need(host.receipt() is None, 'existing_receipt_observe_only')
    p, blobs, before, manifest_raw, manifest_after, plan = prepare(host, request, now)
    # Before-images stay in the private 0700 state; never exported.
    row = dict(plan, state='intent', started_at=now, written=[], files=p['files'],
               before={k: None if v is None else v.hex() for k, v in before.items()},
               manifest_before=manifest_raw.hex())
    host.receipt(row)
    try:
        for f in p['files']:
            dest = DESTINATIONS[f['slot']]
            current = host.read(dest)
            need((None if current is None else sha(current)) == f['before_sha256'], 'per_file_CAS_changed')
            host.write(dest, blobs[f['slot']])
            row['written'].append(f['slot'])
            host.receipt(row)
        need(sha(host.read(MANIFEST)) == plan['startup_manifest']['before'], 'startup_manifest_CAS_changed')
        host.write(MANIFEST, manifest_after)
        row['written'].append('startup_manifest')
        host.receipt(row)
        result = verify(host)
        need(result['state'] == 'verified', 'after_verification_failed')
        row.update(state='applied', completed_at=time.time())
    except Exception as error:
        row.update(state='stopped_partial', reason=error.args[0] if isinstance(error, Refused) else type(error).__name__)
        host.receipt(row)
        undo = rollback(host)
        row = host.receipt()
        # Keep the failure visible; the own restoration is recorded beside it.
        row.update(state='stopped_partial', own_rollback=undo['state'])
    host.receipt(row)
    return {k: v for k, v in row.items() if k not in ('before', 'manifest_before')}


def verify(host):
    row = host.receipt()
    need(row is not None, 'no_receipt')
    p = validate_package_from_receipt(row)
    mismatch = [f['slot'] for f in p if sha(host.read(DESTINATIONS[f['slot']]) or b'') != f['after_sha256']]
    manifest = host.read(MANIFEST)
    if sha(manifest) != row['startup_manifest']['after']:
        mismatch.append('startup_manifest')
    else:
        # Same check the daemon runs at startup.
        for rel, expected in json.loads(manifest).items():
            if sha(host.read(DEPLOY + '/' + rel) or b'') != expected:
                mismatch.append('startup_inventory:' + rel)
    if sha(host.read(CONTRACT)) != row['contract_sha256']:
        mismatch.append('activation_contract_changed')
    return {'state': 'verified' if not mismatch else 'not_verified', 'mismatch': mismatch}


def validate_package_from_receipt(row):
    # The receipt is Root-private; rebind it to the pinned inventory anyway.
    files = row.get('files')
    need(type(files) is list and sha(canonical(files)) == ICLOUD_REVIEW_FILES, 'receipt_inventory_changed')
    return files


def rollback(host):
    row = host.receipt()
    need(row is not None and row.get('state') in ('applied', 'stopped_partial', 'intent')
         and 'own_rollback' not in row, 'nothing_to_roll_back')
    files = validate_package_from_receipt(row)
    written = set(row['written'])
    blockers = []
    if 'startup_manifest' in written:
        if sha(host.read(MANIFEST)) == row['startup_manifest']['after']:
            host.write(MANIFEST, bytes.fromhex(row['manifest_before']))
        else:
            blockers.append('startup_manifest')
    for f in reversed(files):
        if f['slot'] not in written:
            continue
        dest = DESTINATIONS[f['slot']]
        current = host.read(dest)
        if current is None or sha(current) != f['after_sha256']:
            blockers.append(f['slot'])  # foreign change: never overwrite it
            continue
        old = row['before'][f['slot']]
        if old is None:
            host.remove(dest)
        else:
            host.write(dest, bytes.fromhex(old))
    def original(f):
        current = host.read(DESTINATIONS[f['slot']])
        return current is None if f['before_sha256'] is None else (
            current is not None and sha(current) == f['before_sha256'])
    restored = all(original(f) for f in files if f['slot'] in written and f['slot'] not in blockers)
    row.update(state='rolled_back' if not blockers and restored else 'rollback_blocked_foreign_change',
               rollback_blockers=blockers, rolled_back_at=time.time())
    host.receipt(row)
    return {'state': row['state'], 'blockers': blockers}


def status(host):
    row = host.receipt()
    if row is None:
        return {'state': 'no_receipt'}
    return {k: v for k, v in row.items() if k not in ('before', 'manifest_before')}


def main(argv, host=None, now=None):
    verb = argv[0] if argv else ''
    need(verb in ('prepare', 'apply', 'verify', 'rollback', 'status'), 'verb_refused')
    now = time.time() if now is None else now
    if host is None:
        need(os.geteuid() == 0, 'root_required')
        if verb == 'apply' and not STATE.exists():
            STATE.mkdir(mode=0o700)
        host = Host('/', STATE, runtime=True)
    try:
        if verb in ('prepare', 'apply'):
            need(len(argv) == 2, 'request_folder_required')
        if verb == 'prepare':
            return prepare(host, argv[1], now)[-1]
        if verb == 'apply':
            result = apply(host, argv[1], now)
            return result
        return {'verify': verify, 'rollback': rollback, 'status': status}[verb](host)
    except Refused as error:
        out = {'state': 'refused', 'reason': error.args[0], 'writes': 0, 'automatic_retry': False}
        if len(error.args) > 1:
            out['pinned_by'] = error.args[1]
        return out


if __name__ == '__main__':
    print(json.dumps(main(sys.argv[1:]), sort_keys=True))
