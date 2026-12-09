import json
from pathlib import Path
import tempfile
import unittest

from release_integrity import CONTRACT, MANIFEST, PREFIX, digest, proposal


class IntegrityReview(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.existing = self.root / 'proof_contract.py'
        self.existing.write_bytes(b'original')
        verifier = self.root / 'external_verifier.py'
        verifier.write_bytes(b'changed independently')
        self.verifier = str(verifier)
        contract = (self.root / CONTRACT)
        contract.parent.mkdir()
        contract.write_text(json.dumps({'program_hashes':{self.verifier:digest(b'approved')}}))
        self.manifest = self.root / MANIFEST
        self.manifest.write_text(json.dumps({CONTRACT:digest(contract.read_bytes()),
                                            self.existing.name:digest(b'original')}))
        self.before = {PREFIX+self.existing.name:digest(b'original'), PREFIX+'review.py':None}
        self.after = {PREFIX+self.existing.name:digest(b'replacement'), PREFIX+'review.py':digest(b'new')}

    def test_proposes_only_reviewed_hash_updates(self):
        prior = self.manifest.read_bytes()
        report = proposal(self.root, self.before, self.after)
        self.assertEqual(report['installed_file_hash_updates'],
                         {'proof_contract.py':digest(b'replacement'), 'review.py':digest(b'new')})
        self.assertEqual(report['preexisting_program_hash_drift'], [self.verifier])
        self.assertNotIn(self.verifier, report['program_hash_updates'])
        self.assertTrue(report['requires_independent_seal'])
        self.assertEqual(self.manifest.read_bytes(), prior)

    def test_installed_drift_blocks_proposal(self):
        self.existing.write_bytes(b'unreviewed')
        with self.assertRaisesRegex(ValueError, 'installed_program_changed'):
            proposal(self.root, self.before, self.after)

    def test_source_cannot_replace_manifest_or_contract(self):
        for name in (MANIFEST, CONTRACT):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, 'package_contains_control_document'):
                proposal(self.root, self.before, {**self.after, PREFIX+name:digest(b'other')})
