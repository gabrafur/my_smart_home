"""Tests for the iCloud release contract operator and the daemon patch.

They run on a private copy of the installed deployment daemon (readable files
only) and of the published iCloud tree. Without the installed daemon they skip.
"""
import hashlib, importlib.util, json, os, pathlib, shutil, sqlite3, subprocess, sys, tempfile, unittest
from unittest import mock

# The tests live one level below the operator so unittest discovery never
# imports the sealed containment package, which needs Home Assistant.
HERE = pathlib.Path(__file__).resolve().parents[1]
REPO = HERE.parents[2]
SEALED_COMMIT = '96da8b178e7c4b9d245bda556a4f978d1e2626c5'
PROGRAM = pathlib.Path('/usr/local/lib/raspberry-mcp-deploy')
spec = importlib.util.spec_from_file_location('seal_contract', HERE / 'seal_contract.py')
seal = importlib.util.module_from_spec(spec); spec.loader.exec_module(seal)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def installed_state():
    """'before' until the contract is applied, 'after' once the daemon is patched."""
    try:
        current = {n: sha((PROGRAM / n).read_bytes()) for n in seal.DAEMON_BEFORE}
    except OSError:
        return None
    return 'before' if current == seal.DAEMON_BEFORE else 'after' if current == seal.DAEMON_AFTER else None


def installed_daemon():
    # The operator rehearsal needs the unpatched daemon and the October contract.
    return installed_state() == 'before'


class SourceTest(unittest.TestCase):
    def test_published_identity_and_containment(self):
        # The contract was sealed against this commit; later iCloud changes
        # (such as a reviewed Core admission) retire it with the container.
        live = {n: subprocess.run(['git', 'show', SEALED_COMMIT + ':homeassistant/custom_components/icloud/' + n],
                                  cwd=REPO, check=True, capture_output=True).stdout for n in seal.FILES}
        self.assertEqual(seal.identity(live), seal.CANDIDATE['release_revision'])
        self.assertEqual(live['release_identity.py'], seal.identity_source(seal.CANDIDATE['release_revision']))
        contained = dict(live)
        for name in seal.CONTAINMENT_OVERRIDES:
            contained[name] = (HERE / 'containment' / name).read_bytes()
        self.assertEqual(seal.identity(contained), seal.CONTAINMENT['release_revision'])
        # Containment never builds the iCloud client and aborts every flow.
        init = contained['__init__.py'].decode()
        self.assertNotIn('pyicloud', init)
        self.assertIn('observation_at=observation_at', init)
        self.assertEqual(contained['config_flow.py'].decode().count("async_abort(reason='maintenance_required')"), 3)


class Synthetic(seal.Runtime):
    def __init__(self, h):
        self.h = h; self.calls = []; self.load_ok = True
    def inspect(self, h):
        return {'id': seal.CONTAINER, 'image': seal.IMAGE, 'running': True, 'mount': str(h.ha)}
    def service(self, verb):
        self.calls.append(verb)
    def loaded(self, h, revision):
        return self.load_ok


@unittest.skipUnless(installed_daemon(), 'unpatched deployment daemon not available')
class OperatorTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); root = pathlib.Path(self.tmp.name)
        self.h = seal.Host(root)
        shutil.copytree(PROGRAM, self.h.program, ignore=shutil.ignore_patterns('__pycache__', '.mcp-*'))
        self.h.deploy_state.mkdir(parents=True)
        (self.h.deploy_state / 'approved.json').write_bytes(
            seal.canonical({'schema_version': 1, 'approved_revision': seal.OLD_REVISION}))
        db = sqlite3.connect(self.h.deploy_state / 'journal.sqlite3')
        db.execute('CREATE TABLE operations (id TEXT PRIMARY KEY, revision TEXT, phase TEXT, reason TEXT, mode TEXT, created TEXT, updated TEXT, activation TEXT, baseline TEXT, snapshot TEXT, identity TEXT)')
        db.execute('CREATE TABLE corrections (predecessor TEXT PRIMARY KEY,successor TEXT UNIQUE,prior_revision TEXT,revision TEXT,prior_row_sha256 TEXT,prior_audit_sha256 TEXT,created TEXT)')
        db.execute("INSERT INTO operations(id,phase) VALUES('62e82797768c4e66a599430e7530cffe','held'),('e50f8cfaadfadf718e16dbd544d7d4aa','verified')")
        db.execute("INSERT INTO corrections(predecessor,successor) VALUES('62e82797768c4e66a599430e7530cffe','e50f8cfaadfadf718e16dbd544d7d4aa')")
        db.commit(); db.close()
        shutil.copytree(REPO / 'homeassistant/custom_components/icloud', self.h.target,
                        ignore=shutil.ignore_patterns('__pycache__'))
        (self.h.ha / '.mcp-icloud-proof.json').write_text(json.dumps({
            'schema_version': 2, 'operation_id': seal.PREDECESSOR,
            'release_revision': seal.PRIOR['release_revision'], 'loaded_code_sha256': seal.PRIOR['loaded_code_sha256']}))
        (self.h.ha / '.mcp-icloud-activation.json').write_text(json.dumps({
            'schema_version': 1, 'operation_id': seal.PREDECESSOR, 'release_revision': seal.PRIOR['release_revision']}))
        self.h.lock.write_bytes(b'')
        for p in seal.PROGRAM_PATHS:
            target = root / p.lstrip('/'); target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(p.encode())
        self.rt = Synthetic(self.h)

    def tearDown(self):
        self.tmp.cleanup()

    def plan(self):
        return seal.main(['plan'], self.h, self.rt)

    def test_plan_writes_nothing_outside_its_state(self):
        before = (self.h.program / 'installed-files.json').read_bytes()
        result = self.plan()
        self.assertEqual(result['targets'], 54)
        self.assertEqual((self.h.program / 'installed-files.json').read_bytes(), before)
        self.assertEqual(self.rt.calls, [])

    def test_apply_seals_enables_and_rolls_back(self):
        planned = self.plan()
        result = seal.main(['apply', planned['plan_sha256']], self.h, self.rt)
        self.assertEqual(result['state'], 'applied')
        contract = json.loads((self.h.program / 'release/activation.json').read_bytes())
        self.assertEqual(sha(seal.canonical(contract)), planned['revision'])
        self.assertEqual(contract['correction']['predecessor_source'], 'external_activation_nonce')
        self.assertEqual(contract['candidate']['files'], contract['baseline'])
        enabled = json.loads((self.h.program / 'activation-enabled.json').read_bytes())
        self.assertEqual(enabled['approved_revision'], planned['revision'])
        installed = json.loads((self.h.program / 'installed-files.json').read_bytes())
        for name, expected in installed.items():
            self.assertEqual(sha((self.h.program / name).read_bytes()), expected, name)
        self.assertEqual(self.rt.calls, ['stop', 'start'])
        self.assertEqual(seal.main(['verify'], self.h, self.rt)['state'], 'verified')
        self.assertEqual(seal.main(['rollback'], self.h, self.rt)['state'], 'rolled_back')
        self.assertEqual(json.loads((self.h.program / 'activation-enabled.json').read_bytes())['approved_revision'],
                         seal.OLD_REVISION)

    def test_changed_plan_is_refused_without_writes(self):
        self.plan()
        with self.assertRaisesRegex(ValueError, 'plan_changed_since_approval'):
            seal.main(['apply', '0' * 64], self.h, self.rt)
        self.assertEqual(self.rt.calls, [])

    def test_unloadable_release_restores_every_row(self):
        planned = self.plan(); before = (self.h.program / 'installed-files.json').read_bytes()
        self.rt.load_ok = False
        result = seal.main(['apply', planned['plan_sha256']], self.h, self.rt)
        self.assertEqual(result['state'], 'restored_after_failure')
        self.assertEqual((self.h.program / 'installed-files.json').read_bytes(), before)
        self.assertEqual(self.rt.calls[-1], 'restart')

    def test_foreign_proof_or_nonce_is_refused(self):
        (self.h.ha / '.mcp-icloud-activation.json').write_text(json.dumps({
            'schema_version': 1, 'operation_id': 'f' * 32, 'release_revision': seal.PRIOR['release_revision']}))
        with self.assertRaisesRegex(ValueError, 'prior_proof_or_nonce_changed'):
            self.plan()

    def test_unresolved_operation_is_refused(self):
        db = sqlite3.connect(self.h.deploy_state / 'journal.sqlite3')
        db.execute("INSERT INTO operations(id,phase) VALUES('ab'*16,'held')"); db.commit(); db.close()
        with self.assertRaisesRegex(ValueError, 'unresolved_deploy_operation'):
            self.plan()


@unittest.skipUnless(installed_state(), 'installed deployment daemon not available')
class PatchedDaemonTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.dir = pathlib.Path(self.tmp.name)
        for name in ('coordinator.py', 'fixed_runtime.py', 'file_transaction.py', 'privilege_contract.py', 'proof_contract.py'):
            shutil.copyfile(PROGRAM / name, self.dir / name)
        if installed_state() == 'after':
            subprocess.run(['git', 'apply', '-R', '-p1', str(HERE / 'daemon.patch')], cwd=self.dir, check=True)
        for name, expected in seal.DAEMON_BEFORE.items():
            self.assertEqual(sha((self.dir / name).read_bytes()), expected)
        subprocess.run(['git', 'apply', '-p1', str(HERE / 'daemon.patch')], cwd=self.dir, check=True)
        sys.path.insert(0, str(self.dir))
        for name in ('coordinator', 'fixed_runtime', 'file_transaction', 'privilege_contract', 'proof_contract'):
            sys.modules.pop(name, None)
        import coordinator, fixed_runtime
        self.coordinator, self.runtime = coordinator, fixed_runtime

    def tearDown(self):
        sys.path.remove(str(self.dir)); self.tmp.cleanup()

    def test_patch_reproduces_pinned_hashes(self):
        for name, expected in seal.DAEMON_AFTER.items():
            self.assertEqual(sha((self.dir / name).read_bytes()), expected)

    def boundary(self, proof, nonce):
        spec = {'operation_id': seal.OPERATION, 'predecessor_operation_id': seal.PREDECESSOR,
                'predecessor_source': 'external_activation_nonce', 'prior_proof': dict(seal.PRIOR)}
        b = object.__new__(self.runtime.DockerBoundary); b.contract = {'correction': spec}
        files = {self.runtime.PROOF: json.dumps(proof).encode(), self.runtime.NONCE: json.dumps(nonce).encode()}
        return b, mock.patch.object(self.runtime, 'public_file', lambda path, **_: files[path])

    def proof(self, **change):
        fields = sorted(self.runtime.PROOF_FIELDS | {'published_at', 'native_contract'})
        row = dict.fromkeys(fields, 'x')
        row.update(schema_version=2, source='homeassistant.main_process.icloud', operation_id=seal.PREDECESSOR,
                   release_revision=seal.PRIOR['release_revision'], loaded_code_sha256=seal.PRIOR['loaded_code_sha256'])
        row.update(change); return row

    def test_succession_requires_proof_and_nonce(self):
        nonce = {'schema_version': 1, 'operation_id': seal.PREDECESSOR, 'release_revision': seal.PRIOR['release_revision']}
        b, patch = self.boundary(self.proof(), nonce)
        with patch:
            self.assertTrue(b.prior_proof_matches())
        b, patch = self.boundary(self.proof(), dict(nonce, operation_id='f' * 32))
        with patch:
            self.assertFalse(b.prior_proof_matches())
        b, patch = self.boundary(self.proof(loaded_code_sha256='0' * 64), nonce)
        with patch:
            self.assertFalse(b.prior_proof_matches())

    def fixture(self, correction):
        root = self.dir / 'state'; root.mkdir(mode=0o700); (root / 'live').mkdir()
        payload = {'a.py': b'x'}
        files = {'a.py': sha(b'x')}
        manifest = {'environment': 'synthetic_fixture', 'baseline': files, 'candidate': {'files': files},
                    'containment': {'files': files}, 'container_id': 'c', 'image': 'i', 'correction': correction}
        boundary = mock.Mock(synthetic_only=True)
        return self.coordinator.Coordinator(root, manifest, payload, payload, boundary)

    def test_external_predecessor_and_intact_retired_link(self):
        spec = {'operation_id': seal.OPERATION, 'predecessor_operation_id': seal.PREDECESSOR,
                'predecessor_source': 'external_activation_nonce', 'prior_proof': dict(seal.PRIOR)}
        c = self.fixture(spec)
        view = c.status(seal.PREDECESSOR)
        self.assertEqual((view['phase'], view['reason'], view['correction']), ('held', 'corrective_operation_pending', None))
        held = ('62e82797768c4e66a599430e7530cffe', 'old', 'held', 'observed', 'candidate', 't', 't', None, '{}', None, None)
        c.db.execute('INSERT INTO operations VALUES(?,?,?,?,?,?,?,?,?,?,?)', held)
        self.assertEqual(c.pending_count(), 1)
        c.db.execute('INSERT INTO operations VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                     ('e50f8cfaadfadf718e16dbd544d7d4aa', 'mid', 'verified', 'ok', 'candidate', 't', 't', None, '{}', None, None))
        c.db.row_factory = sqlite3.Row
        prior = dict(c.db.execute('SELECT * FROM operations WHERE id=?', (held[0],)).fetchone())
        audit = self.coordinator.sha(self.coordinator.canonical([]))
        c.db.execute('INSERT INTO corrections VALUES(?,?,?,?,?,?,?)', (held[0], 'e50f8cfaadfadf718e16dbd544d7d4aa', 'old', 'mid',
                     self.coordinator.sha(self.coordinator.canonical(prior)), audit, 't'))
        self.assertEqual(c.pending_count(), 0)
        # Any edit to the retired row puts it back among unresolved operations.
        c.db.execute("UPDATE operations SET reason='edited' WHERE id=?", (held[0],))
        self.assertEqual(c.pending_count(), 1)
        c.close()


if __name__ == '__main__':
    unittest.main()
