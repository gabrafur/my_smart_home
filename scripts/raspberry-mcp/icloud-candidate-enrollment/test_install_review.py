import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import install_review as ir  # noqa: E402


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


class Fixture(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.root, self.state, self.request = self.tmp / 'root', self.tmp / 'state', self.tmp / 'request'
        for d in (self.state, self.request):
            d.mkdir()
        files, rollback, manifest = [], [], {'coordinator.py': sha(b'coordinator')}
        for i, (slot, dest) in enumerate(ir.DESTINATIONS.items()):
            target = self.root / dest.lstrip('/')
            target.parent.mkdir(parents=True, exist_ok=True)
            after = ('after-%s\n' % slot).encode()
            (self.request / (slot + '.blob')).write_bytes(after)
            before = None
            if i % 3 != 2:  # mix of replacements and additions
                body = ('before-%s\n' % slot).encode()
                target.write_bytes(body)
                before = sha(body)
                if dest.startswith(ir.DEPLOY + '/'):
                    manifest[dest[len(ir.DEPLOY) + 1:]] = before
            files.append({'slot': slot, 'before_sha256': before, 'after_sha256': sha(after)})
            rollback.append({'slot': slot, 'before_sha256': before, 'after_sha256': sha(after),
                             'restore': 'remove_if_hash_matches' if before is None else 'restore_verified_before_bytes'})
        (self.root / ir.DEPLOY.lstrip('/') / 'coordinator.py').write_bytes(b'coordinator')
        (self.root / ir.MANIFEST.lstrip('/')).write_bytes(json.dumps(manifest).encode())
        (self.root / ir.CONTRACT.lstrip('/')).write_bytes(b'{"sealed":true}')
        package = {'package_id': '', 'kind': ir.ICLOUD_REVIEW_KIND, 'files': files, 'expires_at': 2000,
                   'maximum_bytes': 4096, 'required_gate': 'root_native_installation_v1', 'legacy_manifest_sha256': None}
        inventory = sha(ir.canonical(files))
        package['package_id'] = inventory[:32]
        package['manifest_sha256'] = sha(ir.canonical({k: package[k] for k in ('package_id', 'kind', 'files', 'expires_at')}))
        (self.request / 'package.json').write_text(json.dumps(package))
        (self.request / 'rollback.json').write_text(json.dumps({'files': rollback, 'from_manifest_sha256': package['manifest_sha256']}))
        self.files = files
        for name, value in (('ICLOUD_REVIEW_FILES', inventory), ('MAXIMUM_BYTES', 4096)):
            self.enterContext(mock.patch.object(ir, name, value))
        self.pending = self.enterContext(mock.patch.object(ir, 'pending_operations', return_value=0))
        self.snapshot = self.tree()

    def host(self):
        return ir.Host(self.root, self.state, journal=self.tmp / 'none.sqlite3')

    def run_verb(self, *argv, now=1000):
        return ir.main(list(argv), host=self.host(), now=now)

    def tree(self):
        return {str(p.relative_to(self.root)): p.read_bytes() for p in sorted(self.root.rglob('*')) if p.is_file()}


class InstallReviewTest(Fixture):
    def test_apply_verify_and_own_rollback(self):
        self.assertEqual(self.run_verb('prepare', str(self.request))['state'], 'prepared')
        self.assertEqual(self.tree(), self.snapshot)
        out = self.run_verb('apply', str(self.request))
        self.assertEqual(out['state'], 'applied')
        self.assertNotIn('before', out)
        self.assertEqual(self.run_verb('verify'), {'state': 'verified', 'mismatch': []})
        manifest = json.loads((self.root / ir.MANIFEST.lstrip('/')).read_bytes())
        for f in self.files:
            dest = ir.DESTINATIONS[f['slot']]
            self.assertEqual(sha((self.root / dest.lstrip('/')).read_bytes()), f['after_sha256'])
            if dest.startswith(ir.DEPLOY + '/'):
                self.assertEqual(manifest[dest[len(ir.DEPLOY) + 1:]], f['after_sha256'])
        self.assertEqual((self.root / ir.CONTRACT.lstrip('/')).read_bytes(), b'{"sealed":true}')
        self.assertEqual(self.run_verb('rollback')['state'], 'rolled_back')
        self.assertEqual(self.tree(), self.snapshot)
        # The receipt is never replayed by a second apply.
        self.assertEqual(self.run_verb('apply', str(self.request))['reason'], 'existing_receipt_observe_only')

    def test_altered_package_is_refused_without_writes(self):
        blob = self.request / (self.files[0]['slot'] + '.blob')
        blob.write_bytes(blob.read_bytes() + b'x')
        self.assertEqual(self.run_verb('apply', str(self.request))['reason'], 'sealed_payload_changed')
        self.assertEqual(self.tree(), self.snapshot)

    def test_changed_inventory_is_refused(self):
        p = json.loads((self.request / 'package.json').read_text())
        p['files'][0]['after_sha256'] = '0' * 64
        (self.request / 'package.json').write_text(json.dumps(p))
        self.assertEqual(self.run_verb('prepare', str(self.request))['reason'], 'icloud_review_inventory_changed')

    def test_expired_package_is_refused(self):
        self.assertEqual(self.run_verb('prepare', str(self.request), now=3000)['reason'], 'package_admission_expired')

    def test_before_cas_and_existing_addition(self):
        added = next(f for f in self.files if f['before_sha256'] is None)
        (self.root / ir.DESTINATIONS[added['slot']].lstrip('/')).write_bytes(b'foreign')
        self.assertEqual(self.run_verb('apply', str(self.request))['reason'], 'before_CAS_changed')

    def test_external_pin_names_policy_and_slot(self):
        pinned = next(f for f in self.files if f['slot'] == 'icloud_frontend')
        policy = self.root / ir.EXTERNAL_PINS[0].lstrip('/')
        policy.parent.mkdir(parents=True)
        policy.write_text(json.dumps({'dependencies': {ir.DESTINATIONS['icloud_frontend']: pinned['before_sha256']}}))
        out = self.run_verb('apply', str(self.request))
        self.assertEqual(out['reason'], 'sealed_dependency_pin_requires_separate_approval')
        self.assertEqual(out['pinned_by'], [{'policy': ir.EXTERNAL_PINS[0], 'slot': 'icloud_frontend'}])
        self.assertEqual(self.tree()['%s' % ir.EXTERNAL_PINS[0].lstrip('/')], policy.read_bytes())

    def test_unresolved_deploy_operation_blocks(self):
        self.pending.return_value = 1
        self.assertEqual(self.run_verb('apply', str(self.request))['reason'], 'unresolved_deploy_operation')
        self.assertEqual(self.tree(), self.snapshot)

    def test_partial_failure_restores_own_writes(self):
        real = ir.Host.write
        calls = []

        def flaky(host, name, body):
            calls.append(name)
            if len(calls) == 4:
                raise OSError('disk')
            return real(host, name, body)
        with mock.patch.object(ir.Host, 'write', flaky):
            out = self.run_verb('apply', str(self.request))
        self.assertEqual(out['state'], 'stopped_partial')
        self.assertEqual(out['reason'], 'OSError')
        self.assertEqual(out['own_rollback'], 'rolled_back')
        self.assertEqual(self.tree(), self.snapshot)

    def test_foreign_change_blocks_only_that_slot(self):
        self.run_verb('apply', str(self.request))
        dest = self.root / ir.DESTINATIONS['icloud_client'].lstrip('/')
        dest.write_bytes(b'foreign')
        out = self.run_verb('rollback')
        self.assertEqual(out, {'state': 'rollback_blocked_foreign_change', 'blockers': ['icloud_client']})
        self.assertEqual(dest.read_bytes(), b'foreign')

    def test_verify_detects_startup_inventory_drift(self):
        self.run_verb('apply', str(self.request))
        (self.root / ir.DEPLOY.lstrip('/') / 'coordinator.py').write_bytes(b'changed')
        self.assertEqual(self.run_verb('verify')['mismatch'], ['startup_inventory:coordinator.py'])


if __name__ == '__main__':
    unittest.main()
