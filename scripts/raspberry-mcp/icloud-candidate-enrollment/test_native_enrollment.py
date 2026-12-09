"""Exercise the native catalogue patch on operator-provided source and package copies."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent


@unittest.skipUnless(os.environ.get('ICLOUD_NATIVE_REQUEST'), 'requires the private fixed native request')
class NativeEnrollment(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        request = Path(os.environ['ICLOUD_NATIVE_REQUEST'])
        cls.record = json.loads((request / 'package.json').read_bytes())
        cls.original = Path('/usr/local/lib/raspberry-maintenance-installer')
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.stage = Path(tmp.name)
        for name in ('fixed_installer.py', 'package_enrollment.py'):
            shutil.copyfile(cls.original/name, cls.stage/name)
        patch = HERE/'native-enrollment.patch'
        subprocess.run(['git', 'apply', '--', str(patch)], cwd=cls.stage, check=True)
        subprocess.run(['git', 'apply', '--reverse', '--check', '--', str(patch)], cwd=cls.stage, check=True)
        cls.installer = cls.load(cls.stage/'fixed_installer.py')
        cls.enrollment = cls.load(cls.stage/'package_enrollment.py')

    @staticmethod
    def load(path):
        spec = importlib.util.spec_from_file_location(path.stem, path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod

    def test_catalogue_accepts_exact_record(self):
        self.assertEqual(self.installer.validate_catalogue_record(self.record), self.record)
        self.installer.FixedInstaller({self.record['package_id']:self.record}, None)

    def test_rejects_changed_inventory_and_metadata(self):
        for field, value in [('expires_at',0), ('package_id','a'*32), ('manifest_sha256','0'*64),
                             ('required_gate','disabled'), ('maximum_bytes',65536),
                             ('legacy_manifest_sha256','0'*64)]:
            with self.subTest(field=field), self.assertRaises(self.installer.Refused):
                self.installer.validate_catalogue_record({**self.record, field:value})
        for field, value in [('slot','extra'), ('before_sha256',None), ('after_sha256','0'*64)]:
            record = copy.deepcopy(self.record)
            record['files'][0][field] = value
            with self.subTest(field=field), self.assertRaises(self.installer.Refused):
                self.installer.validate_catalogue_record(record)

    def test_does_not_grant_installer_write_access(self):
        native = self.load(self.original/'fixed_installer.py')
        self.assertEqual(self.installer.SLOTS, native.SLOTS)
        engine = self.installer.FixedInstaller({self.record['package_id']:self.record}, None)
        with self.assertRaisesRegex(self.installer.Refused,'package_kind_refused'):
            engine.package(self.record['package_id'])

    def test_native_owner_grant_is_still_required(self):
        capsule = dict(schema_version=1,kind='owner_reviewed_package_enrollment_v1',package=self.record,
                       payloads={},validation={},validation_artifacts={},owner_review_sha256=None,expires_at=0)
        grant = dict(enabled=False,capsule_sha256=None,owner_review_sha256=None,expires_at=0,source_hashes={})
        with self.assertRaisesRegex(ValueError, 'owner_package_enrollment_disabled'):
            self.enrollment.preflight(capsule,grant,None,self.installer.validate_catalogue_record)
