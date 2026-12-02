"""Synthetic tests of the codex-models Root helper: no real policy, unit or systemd is touched."""
import hashlib, importlib.util, json, os, sqlite3, tempfile, unittest
from pathlib import Path
from unittest import mock

SPEC = importlib.util.spec_from_file_location('reconcile', Path(__file__).with_name('codex-model-reconcile-root.py'))
reconcile = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(reconcile)


def sha(data):
    return hashlib.sha256(data).hexdigest()


class Helper(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.paths = {name: root / name for name in ('catalog.json', 'repair.json', 'component.json', 'guard.service', 'jobs.sqlite3', 'coordinator.lock')}
        self.repair = json.dumps({'resume_enrollment': {'profile': {'model': 'gpt-6.1-sol', 'sandbox': 'danger-full-access'}}}, indent=2).encode()
        self.paths['repair.json'].write_bytes(self.repair)
        self.component = json.dumps({'dependencies': {str(reconcile.REPAIR_POLICY): sha(self.repair)}}, indent=2).encode()
        self.paths['component.json'].write_bytes(self.component)
        self.unit = f'ExecStart=/usr/bin/python3 root_bootstrap.py {sha(self.component)} guard\n'.encode()
        self.paths['guard.service'].write_bytes(self.unit)
        self.paths['coordinator.lock'].write_bytes(b'')
        db = sqlite3.connect(self.paths['jobs.sqlite3'])
        db.execute('CREATE TABLE repair_resume_receipts(id TEXT, request_hash TEXT, state TEXT, result TEXT, at REAL)')
        db.execute("INSERT INTO repair_resume_receipts VALUES('a','h','verified','{}',1)")
        db.commit(); db.close()
        self.catalog('gpt-6.2-sol')
        self.systemctl = []
        patches = [
            mock.patch.object(reconcile, 'CATALOG', self.paths['catalog.json']),
            mock.patch.object(reconcile, 'CATALOG_UID', os.getuid()),
            mock.patch.object(reconcile, 'COMPONENT_POLICY', self.paths['component.json']),
            mock.patch.object(reconcile, 'GUARD_UNIT', self.paths['guard.service']),
            mock.patch.object(reconcile, 'RECEIPTS', self.paths['jobs.sqlite3']),
            mock.patch.object(reconcile, 'COORDINATOR_LOCK', self.paths['coordinator.lock']),
            mock.patch.object(reconcile.os, 'geteuid', return_value=0),
            mock.patch.object(reconcile.os, 'chown'),
            mock.patch.object(reconcile.subprocess, 'run', side_effect=lambda *a, **k: self.systemctl.append(a[0])),
        ]
        # The component policy keys its pin by the real repair policy path; only the file read moves.
        self.real_repair = reconcile.REPAIR_POLICY
        for item in patches:
            item.start(); self.addCleanup(item.stop)
        self.addCleanup(self.tmp.cleanup)

    def catalog(self, slug, levels=('low', 'medium', 'high')):
        self.paths['catalog.json'].write_text(json.dumps({'schema_version': 1, 'newest': {'sol': {'slug': slug, 'reasoning_levels': list(levels)}}}))
        os.chmod(self.paths['catalog.json'], 0o644)

    def run_helper(self):
        with mock.patch.object(reconcile, 'REPAIR_POLICY', self.paths['repair.json']):
            # Keep the dependency key the installed component policy uses.
            original = reconcile.reconcile
            component = json.loads(self.paths['component.json'].read_bytes())
            if str(self.paths['repair.json']) not in component['dependencies']:
                text = self.paths['component.json'].read_bytes().replace(str(self.real_repair).encode(), str(self.paths['repair.json']).encode())
                self.paths['component.json'].write_bytes(text)
                self.paths['guard.service'].write_bytes(self.unit.replace(sha(self.component).encode(), sha(text).encode()))
            try:
                return original()
            except reconcile.Stop as stop:
                return stop.state, stop.reason, stop.status

    def test_updates_whole_custody_chain_and_reloads(self):
        self.assertEqual(self.run_helper(), ('updated', 'gpt-6.2-sol', 'none'))
        repair = self.paths['repair.json'].read_bytes()
        component = self.paths['component.json'].read_bytes()
        self.assertEqual(json.loads(repair)['resume_enrollment']['profile']['model'], 'gpt-6.2-sol')
        self.assertEqual(json.loads(component)['dependencies'][str(self.paths['repair.json'])], sha(repair))
        self.assertIn(sha(component).encode(), self.paths['guard.service'].read_bytes())
        self.assertEqual(self.systemctl, [['/usr/bin/systemctl', 'daemon-reload']])

    def test_same_or_older_model_changes_nothing(self):
        for slug in ('gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-sol'):
            self.catalog(slug)
            self.assertEqual(self.run_helper(), ('current', 'gpt-6.1-sol', 'none'))
        self.assertEqual(self.paths['repair.json'].read_bytes(), self.repair)
        self.assertEqual(self.systemctl, [])

    def test_other_category_or_reasoning_is_refused(self):
        for slug, levels in (('gpt-6.2-terra', ('high',)), ('gpt-7-sol-preview', ('high',)), ('gpt-7-sol', ('low',))):
            self.catalog(slug, levels)
            self.assertEqual(self.run_helper()[0], 'refused')
        self.assertEqual(self.paths['repair.json'].read_bytes(), self.repair)

    def test_writable_catalog_is_untrusted(self):
        os.chmod(self.paths['catalog.json'], 0o666)
        self.assertEqual(self.run_helper(), ('refused', 'catalog_file_untrusted', 65))

    def test_unverified_receipt_waits(self):
        db = sqlite3.connect(self.paths['jobs.sqlite3'])
        db.execute("INSERT INTO repair_resume_receipts VALUES('b','h','begun','{}',2)"); db.commit(); db.close()
        self.assertEqual(self.run_helper(), ('refused', 'resume_receipt_unverified', 75))
        self.assertEqual(self.paths['repair.json'].read_bytes(), self.repair)

    def test_busy_coordinator_waits(self):
        import fcntl
        fd = os.open(self.paths['coordinator.lock'], os.O_RDWR)
        fcntl.flock(fd, fcntl.LOCK_EX)
        try:
            # A second open file description conflicts with the held lock.
            self.assertEqual(self.run_helper(), ('refused', 'coordinator_busy', 75))
        finally:
            os.close(fd)

    def test_drifted_chain_is_not_touched(self):
        self.run_helper()  # rewrites keys to the temporary path
        self.catalog('gpt-6.3-sol')
        self.paths['guard.service'].write_bytes(b'ExecStart=other\n')
        self.assertEqual(self.run_helper(), ('failed', 'custody_chain_drift', 70))

    def test_failed_write_restores_every_original(self):
        self.run_helper()
        self.catalog('gpt-6.3-sol')
        before = {name: self.paths[name].read_bytes() for name in ('repair.json', 'component.json', 'guard.service')}
        real = reconcile.write_atomic
        calls = []
        def flaky(path, data):
            calls.append(path)
            if len(calls) == 3:
                raise OSError('disk')
            real(path, data)
        with mock.patch.object(reconcile, 'write_atomic', side_effect=flaky):
            with self.assertRaises(OSError):
                with mock.patch.object(reconcile, 'REPAIR_POLICY', self.paths['repair.json']):
                    reconcile.reconcile()
        for name, data in before.items():
            self.assertEqual(self.paths[name].read_bytes(), data)


if __name__ == '__main__':
    unittest.main()
