"""Release tests with private temporary files and a synthetic native attestor."""
import hashlib
import json
from contextlib import ExitStack
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import activate as release


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        base = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        self.package = base / 'package'
        self.package.mkdir()
        live = base / 'live'
        live.mkdir()
        self.paths = {path: live / (path.parent.name + '-' + path.name)
                      for path in (*release.TARGETS, release.PROOF)}
        # Keep source filenames: the policy uses names as well as absolute paths.
        for original in release.SOURCES:
            self.paths[original] = live / original.name
        self.modules = tuple(self.paths[p] for p in release.MODULES)
        changes = {key: self.paths[getattr(release, key)]
                   for key in ('FRONT', 'V2', 'ENROLL', 'PROOF', 'REPAIR', 'COMPONENT', 'GUARD')}
        changes.update(PACKAGE=self.package, MODULES=self.modules,
                       TARGETS=tuple(self.paths[p] for p in release.TARGETS),
                       SOURCES=tuple(self.paths[p] for p in release.SOURCES), PEER_LOCK=base/'peer.lock')
        self.stack.enter_context(patch.multiple(release, **changes))
        release.PEER_LOCK.touch()
        self.stack.enter_context(patch.object(release, 'sealed', side_effect=lambda p, _: p.read_bytes()))
        self.reload = self.stack.enter_context(patch.object(release.subprocess, 'run'))
        self.stack.enter_context(patch.object(release, 'attestor', side_effect=self.attest))
        manifest = {}
        for p in release.SOURCES:
            p.write_bytes(b'old-' + p.name.encode())
            new = b'new-' + p.name.encode()
            (self.package / p.name).write_bytes(new)
            key = ('frontend/' if p == release.FRONT else 'task-control/') + p.name
            manifest[key] = dict(source=str(p), source_sha256=self.hash(p),
                                 prepared_native_sha256=release.digest(new))
        (self.package / 'SOURCE-MAP.json').write_bytes(release.encode({'files': manifest}))
        for p, deps in ((release.V2, (release.FRONT,)),
                        (release.REPAIR, (release.FRONT, self.modules[0], self.modules[2], self.modules[3])),
                        (release.COMPONENT, (self.modules[0], self.modules[2], release.REPAIR))):
            data = dict(enabled=True, max_sends_per_24h=48, dependencies={str(d): self.hash(d) for d in deps})
            if p == release.V2:
                data['source_hashes'] = {m.name: self.hash(m) for m in self.modules}
            p.write_bytes(release.encode(data))
        release.GUARD.write_text(self.hash(release.COMPONENT))
        release.ENROLL.write_bytes(release.encode({'policy_sha256': self.hash(release.V2), 'executor': 'same'}))
        self.attest('attest')
        self.original = {p: p.read_bytes() for p in (*release.TARGETS, release.PROOF)}

    @staticmethod
    def hash(p):
        return hashlib.sha256(p.read_bytes()).hexdigest()

    def attest(self, verb):
        proof = release.encode({'socket_identity': [1, 2], 'policy_sha256': self.hash(release.V2)})
        if verb == 'attest':
            release.PROOF.write_bytes(proof)
        return {'proof_sha256': release.digest(proof)}

    def test_verified_install_and_rollback_preserve_authority(self):
        release.plan()
        images = release.snapshots()
        release.change(images, False)
        self.assertEqual(json.loads(release.V2.read_bytes())['max_sends_per_24h'], 48)
        self.assertEqual(json.loads(release.ENROLL.read_bytes())['executor'], 'same')
        self.assertEqual(release.GUARD.read_text(), self.hash(release.COMPONENT))
        with self.assertRaises(ValueError):
            release.change(images, False)
        release.change(images, True)
        self.assertTrue(all(p.read_bytes() == data for p, data in self.original.items()))
        self.assertEqual([call.args[0] for call in self.reload.call_args_list],
                         [['/usr/bin/systemctl', 'daemon-reload']] * 2)

    def test_drift_refuses_before_writing_intent(self):
        release.plan()
        release.GUARD.write_bytes(b'concurrent edit')
        with self.assertRaisesRegex(ValueError, 'precondition_changed'):
            release.change(release.snapshots(), False)
        self.assertFalse((self.package / 'apply.intent').exists())
        self.assertEqual(release.V2.read_bytes(), self.original[release.V2])

    def test_partial_write_is_recoverable_from_original_intent(self):
        release.plan()
        images = release.snapshots()
        (self.package / 'apply.intent').write_bytes(b'original')
        release.FRONT.write_bytes(images[release.FRONT][1])
        release.change(images, True)
        self.assertTrue(all(p.read_bytes() == data for p, data in self.original.items()))
