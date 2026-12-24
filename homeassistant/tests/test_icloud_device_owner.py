import asyncio,importlib.util,pathlib,sys,types,unittest
from unittest.mock import patch
import icloud_native_fixture as native
# Import before any test patches socket.socket: in the Home Assistant image this
# loads the real package, whose network stack reads socket.socket at import time.
from test_icloud_manual_auth import loaded_adapter
spec=importlib.util.spec_from_file_location('device_owner_under_test',pathlib.Path(__file__).resolve().parents[1]/'custom_components/icloud/device_owner.py')
adapter=importlib.util.module_from_spec(spec);spec.loader.exec_module(adapter)
ROOT=pathlib.Path(__file__).parent
class AdapterTests(unittest.TestCase):
 def setUp(self):
  self.core=types.SimpleNamespace(**{name:getattr(native,name) for name in dir(native) if not name.startswith('__')})
  self.account=types.SimpleNamespace(fetch_interval=30,family_members_fullname={},owner_fullname='SYNTHETIC_ACCOUNT')
  self.status={getattr(native,n):'SYNTHETIC_'+n for n in ('DEVICE_NAME','DEVICE_ID','DEVICE_CLASS','DEVICE_DISPLAY_NAME','DEVICE_PERSON_ID')}
  guard=patch('socket.socket',side_effect=AssertionError('network_forbidden'));guard.start();self.addCleanup(guard.stop)
 def make(self):return adapter.prepare_device_class(self.core,'2026.10.1')(self.account,object(),self.status)
 def test_missing_member_constructs_without_false_owner(self):
  obj=self.make();self.assertNotIn(native.ATTR_OWNER_NAME,obj._attrs);self.assertEqual(obj._device_id,self.status[native.DEVICE_ID])
 def test_known_member_preserved(self):
  self.account.family_members_fullname[self.status[native.DEVICE_PERSON_ID]]='SYNTHETIC_MEMBER'
  self.assertEqual(self.make()._attrs[native.ATTR_OWNER_NAME],'SYNTHETIC_MEMBER')
 def test_absent_person_field_unknown(self):
  del self.status[native.DEVICE_PERSON_ID];self.assertNotIn(native.ATTR_OWNER_NAME,self.make()._attrs)
 def test_unrelated_required_field_error_not_swallowed(self):
  del self.status[native.DEVICE_ID]
  with self.assertRaises(KeyError):self.make()
 def test_native_update_unchanged(self):
  cls=adapter.prepare_device_class(self.core,'2026.10.1')
  self.assertIs(cls.update,native.IcloudDevice.update);self.assertTrue(issubclass(cls,native.IcloudDevice))
 def test_version_drift_rejected(self):
  with self.assertRaisesRegex(RuntimeError,'unsupported_icloud_core_version'):adapter.prepare_device_class(self.core,'2026.10.2')
 def test_constructor_drift_rejected(self):
  class Changed:
   def __init__(self):pass
  self.core.IcloudDevice=Changed
  with self.assertRaisesRegex(RuntimeError,'icloud_constructor_changed'):adapter.prepare_device_class(self.core,'2026.10.1')
 def test_reviewed_patch_accepts_same_constructor(self):
  cls=adapter.prepare_device_class(self.core,'2026.10.4')
  self.assertIs(cls.update,native.IcloudDevice.update)
  self.assertNotIn(native.ATTR_OWNER_NAME,cls(self.account,object(),self.status)._attrs)
 def test_next_unreviewed_patch_still_rejected(self):
  with self.assertRaisesRegex(RuntimeError,'unsupported_icloud_core_version'):adapter.prepare_device_class(self.core,'2026.10.5')
 def test_reviewed_patch_constructor_drift_still_rejected(self):
  class Changed:
   def __init__(self):pass
  self.core.IcloudDevice=Changed
  with self.assertRaisesRegex(RuntimeError,'icloud_constructor_changed'):adapter.prepare_device_class(self.core,'2026.10.4')
 def test_reviewed_minor_preserves_native_update_and_owner_guard(self):
  cls=adapter.prepare_device_class(self.core,'2026.11.0')
  self.assertIs(cls.update,native.IcloudDevice.update)
  self.assertNotIn(native.ATTR_OWNER_NAME,cls(self.account,object(),self.status)._attrs)
 def test_next_minor_rejected(self):
  with self.assertRaisesRegex(RuntimeError,'unsupported_icloud_core_version'):adapter.prepare_device_class(self.core,'2026.11.3')
 def test_new_version_needs_byte_identical_native_source(self):
  import tempfile
  with tempfile.TemporaryDirectory() as tmp:
   root=pathlib.Path(tmp);(root/'account.py').write_text('reviewed');(root/'translations').mkdir();(root/'translations/pt.json').write_text('{}')
   self.core.__file__=str(root/'account.py')
   digest=adapter.tree_digest(root,('translations','__pycache__'))
   with patch.dict(adapter.REVIEWED_NATIVE_SOURCES,{digest:('SYNTHETIC_PYICLOUD','SYNTHETIC_TREE')}):
    (root/'translations/pt.json').write_text('{"changed":true}')
    self.assertTrue(issubclass(adapter.prepare_device_class(self.core,'2026.11.3'),native.IcloudDevice))
    class Changed:
     def __init__(self):pass
    self.core.IcloudDevice=Changed
    with self.assertRaisesRegex(RuntimeError,'icloud_constructor_changed'):adapter.prepare_device_class(self.core,'2026.11.3')
    self.core.IcloudDevice=native.IcloudDevice
    (root/'extra.py').write_text('new file')
    with self.assertRaisesRegex(RuntimeError,'unsupported_icloud_core_version'):adapter.prepare_device_class(self.core,'2026.11.3')
  self.assertIsNone(adapter.tree_digest('/nonexistent-reviewed-source'))
 def test_second_install_is_idempotent(self):
  cls=adapter.prepare_device_class(self.core,'2026.10.1');self.core.IcloudDevice=cls
  self.assertIs(adapter.prepare_device_class(self.core,'2026.10.1'),cls)
 def test_wrapper_wires_adapter_and_preserves_manual_auth(self):
  with loaded_adapter() as env:
   self.assertTrue(issubclass(env.account.IcloudDevice,native.IcloudDevice))
   self.assertIs(env.account.PyiCloudService,env.sut.GuardedService)
   self.assertIs(env.alias.ManualOtpService,env.sut.GuardedService)
   self.assertIs(env.handlers['icloud'],env.flow)
   # Unload is now guarded: a waiting entry has no platforms to unload.
   self.assertIsNot(env.sut.async_unload_entry,env.core.async_unload_entry)
 def test_reviewed_november_patch_preserves_adapter(self):
  for version in('2026.11.1','2026.11.2','2026.12.0'):
   with self.subTest(version=version):
    self.core.IcloudDevice=native.IcloudDevice
    cls=adapter.prepare_device_class(self.core,version)
    obj=cls(self.account,object(),self.status)
    self.assertNotIn(native.ATTR_OWNER_NAME,obj._attrs)
    self.assertIs(cls.update,native.IcloudDevice.update)
 def test_reviewed_source_binds_its_own_pyicloud(self):
  import tempfile
  with tempfile.TemporaryDirectory() as tmp:
   root=pathlib.Path(tmp);(root/'account.py').write_text('reviewed')
   self.core.__file__=str(root/'account.py')
   self.assertIsNone(adapter.reviewed_pyicloud(self.core))
   digest=adapter.tree_digest(root,('translations','__pycache__'))
   with patch.dict(adapter.REVIEWED_NATIVE_SOURCES,{digest:('SYNTHETIC_PYICLOUD','SYNTHETIC_TREE')}):
    self.assertEqual(adapter.reviewed_pyicloud(self.core),('SYNTHETIC_PYICLOUD','SYNTHETIC_TREE'))
    (root/'account.py').write_text('changed')
    self.assertIsNone(adapter.reviewed_pyicloud(self.core))
  del self.core.__file__
  self.assertIsNone(adapter.reviewed_pyicloud(self.core))
 def test_reviewed_sources_keep_running_and_next_core(self):
  # Core 2026.11.3 runs on the 2026.11.2 source; 2026.12.0 moved to pyicloud 2026.11.1.
  self.assertEqual(adapter.REVIEWED_NATIVE_SOURCES['264fcfee7cc8a324fc08f0096ab4e750ec164db821d82ad03adb87b213e2ebef'][0],'2026.10.1')
  self.assertEqual(adapter.REVIEWED_NATIVE_SOURCES['06f5a3bdf63c222ca42e932f2b4d31e68e3b9395db02f798ffaaec9f4477c8a7'][0],'2026.11.1')
  # Core 2026.12.1 keeps pyicloud 2026.11.1 and is admitted only by its source digest.
  self.assertEqual(adapter.REVIEWED_NATIVE_SOURCES['4f553fdba682635f4686c454397a86f3c4c4f4ffc793c4487b51fcdf504c4cf6'],
   adapter.REVIEWED_NATIVE_SOURCES['06f5a3bdf63c222ca42e932f2b4d31e68e3b9395db02f798ffaaec9f4477c8a7'])
  self.assertEqual(adapter.REVIEWED_NATIVE_SOURCES['8fc15a15a885d797c5b8106e5d9d493fbd2d5fc8f2b0a604cb603a7a45012085'],
   adapter.REVIEWED_NATIVE_SOURCES['4f553fdba682635f4686c454397a86f3c4c4f4ffc793c4487b51fcdf504c4cf6'])
  for version_only in('2026.12.1','2026.12.2','2026.12.3'):
   with self.assertRaisesRegex(RuntimeError,'unsupported_icloud_core_version'):adapter.prepare_device_class(self.core,version_only)
 def test_manifest_requirement_never_reinstalls_a_reviewed_pyicloud(self):
  # Home Assistant pip-installs a custom requirement the image does not satisfy,
  # which would replace the pyicloud reviewed with the Core being started.
  import json,re
  manifest=json.loads((ROOT.parent/'custom_components/icloud/manifest.json').read_text())
  (requirement,)=[r for r in manifest['requirements'] if r.startswith('pyicloud')]
  bounds=re.fullmatch(r'pyicloud>=([0-9.]+),<=([0-9.]+)',requirement)
  self.assertIsNotNone(bounds,requirement)
  release=lambda text:tuple(int(part) for part in text.split('.'))
  low,high=(release(bound) for bound in bounds.groups())
  contains=lambda text:low<=release(text)<=high
  for reviewed,_tree in adapter.REVIEWED_NATIVE_SOURCES.values():
   self.assertTrue(contains(reviewed),reviewed)
  for unreviewed in('2.7.0','2026.11.2','2026.12.0'):
   self.assertFalse(contains(unreviewed),unreviewed)
if __name__=='__main__':unittest.main()
