import importlib.util
import os,time,json,unittest
from pathlib import Path
from unittest.mock import patch
import test_admin_approval as original
a=original.a
class Release(original.Approval):
 def setUp(self):
  super().setUp()
  self.op='4'*32
  self.globalfile=self.house/'release'
  self.globalfile.mkdir()
  self.item=self.globalfile/('release-'+self.op+'.json')
  self.file1=self.house/'homeassistant/packages/test.yaml'
  self.file1.parent.mkdir()
  self.file2=self.house/'homeassistant/dashboards/ui.yaml'
  self.flows=self.house/'nodered/flows.json'
  self.flows.parent.mkdir()
  self.flows.write_text('[{"id":"after"}]')
  self.enterContext(patch.object(a,'RELEASE_DIR',self.globalfile))
  self.enterContext(patch.object(a.c,'sealed_json',self.sealed))
  self.enterContext(patch.object(a.c,'RootCoordinator')).return_value.revoked.return_value=False
  self.policy=self.root/'policy'
  self.policy.write_bytes(b'active')
  self.enterContext(patch.object(a.c,'POLICY',self.policy))
  def files(f):
   return [dict(path=str(f),before=None,after=[a.sha(b'new\n'),384,*original.ME],source='tool.sh')]
  self.pkg=self.plan(domain='home-assistant',scripts=a.SCRIPTS,files=files(self.file1))
  self.ui=self.plan(domain='home-assistant',files=files(self.file2))
  tag=lambda key:a.digest(a.load(key)[1])
  p,u=tag(self.pkg)[:8],tag(self.ui)[:8]
  self.s={'pt-BR':f'Preparar pacote {p} e painéis {u}','en':f'Prepare package {p} and dashboards {u}'}
  self.doc=dict(before='0'*64,after=a.digest(json.loads(self.flows.read_bytes())),policy=a.sha(b'active'),
     profile='1'*64,controller=a.sha(Path(a.__file__).read_bytes()),operation=self.op,
     summary=self.s,package=tag(self.pkg),panels=tag(self.ui))
  ctrl=self.globalfile/'admin_approval.py'
  self.enterContext(patch.object(a,'PROGRAM',ctrl))
  ctrl.write_bytes(Path(a.__file__).read_bytes());ctrl.chmod(0o600)
  (self.package/'source/controller').write_bytes(ctrl.read_bytes())
  control=dict(path=str(ctrl),before=a.live(ctrl),after=[a.sha(ctrl.read_bytes()),420,*original.ME],source='controller')
  data=a.raw(self.doc)
  (self.package/'source/release.json').write_bytes(data)
  self.parent=self.plan(domain='access',files=[dict(path=str(self.item),before=None,after=[a.sha(data),384,*original.ME],source='release.json'),control],summary=self.s)
  self.assertEqual(a.run(self.parent),'applied')
  now=time.time()
  common=dict(operation_id=self.op,before_sha256=self.doc['before'],after_sha256=self.doc['after'],action='apply',plan_sha256='2'*64)
  self.receipt=dict(**common,state='applied',collection_error=None,loaded_configuration_verified=True,credentials_preservation_verified=True,context_preservation_verified=True,completed_at=now)
  self.review=dict(**common,observed_at=now,expires_at=now+900,deploy_type='nodes',qualification_pack_manifest_sha256=self.doc['profile'],root_policy_sha256=self.doc['policy'],owner_summary=self.s)
  self.request=dict(operation_id=self.op,summary=self.s,issued_at=now,expires_at=now+810,level='high',binding_sha256='3'*64)
  self.push(self.request)
 def sealed(self,path):
  if path.name=='receipt.json':return self.receipt
  if path.name=='admission.json':return self.review
  if path.name==self.op+'.json':return dict(uid=original.ME[0],request=self.request)
  raise AssertionError(path)
 def finish(self,k='package'):
  return a.finish_release(self.parent,k)
 def test_link(self):
  self.assertEqual(self.finish(),'applied')
  self.assertEqual(self.finish('panels'),'applied')
  self.assertEqual(len(self.sent),2)
  self.assertEqual(self.file2.read_bytes(),b'new\n')
  for k in ('package','panels'):
   with self.assertRaises(ValueError):self.finish(k)
  for key in (self.parent,self.pkg):
   with self.assertRaisesRegex(ValueError,'rollback_dependents'):a.rollback(key)
  for key in (self.ui,self.pkg,self.parent):self.assertEqual(a.rollback(key),'rolled_back')
  self.assertFalse(self.file1.exists() or self.file2.exists())
 def test_removed_consent(self):
  for key in [self.op,self.sent[0]['operation_id']]:
   f=self.root/'owner'/(key+'.json')
   data=f.read_bytes();f.unlink()
   with self.assertRaises(ValueError):self.finish()
   a.write_new(f,data)
 def test_no_out_of_order(self):
  with self.assertRaises(ValueError):self.finish('panels')
  self.assertFalse(self.file2.exists())
 def reparent(self,doc,control=False):
  data=a.raw(doc);path=self.globalfile/('release-'+doc['operation']+'.json')
  (self.package/'source/release.json').write_bytes(data)
  return self.plan(domain='access',files=[dict(path=str(path),before=None,after=[a.sha(data),384,*original.ME],source='release.json')],summary=doc['summary'])
 def test_next_delivery_needs_no_new_program(self):
  # A later delivery with one stage and no controller file in its plan.
  self.assertEqual(a.rollback(self.parent),'rolled_back')
  (a.PROGRAM).write_bytes(Path(a.__file__).read_bytes())
  doc={**self.doc,'panels':None,'summary':{'pt-BR':'Preparar pacote '+self.doc['package'][:8],'en':'Prepare package '+self.doc['package'][:8]}}
  self.parent=self.reparent(doc);self.assertEqual(a.run(self.parent),'applied')
  now=time.time();self.receipt['completed_at']=now;self.review.update(observed_at=now,expires_at=now+900)
  with self.assertRaisesRegex(ValueError,'release_stage'):self.finish('panels')
  self.assertEqual(self.finish(),'applied')
 def test_consumed_parent_binding_in_both_directions(self):
     path = os.environ.get('ADMIN_APPROVAL_INSTALLED_FIXTURE')
     if not path:
         self.skipTest('requires the separately supplied installed controller fixture')
     spec = importlib.util.spec_from_file_location('installed_admin_approval', path)
     installed = importlib.util.module_from_spec(spec)
     spec.loader.exec_module(installed)
     self.assertEqual(a.rollback(self.parent), 'rolled_back')
     keys = ('STATE', 'REQUESTS', 'HOUSE', 'HOUSE_LOCK', 'ROOTS', 'PROC', 'responder', 'systemd',
             'execute', 'NODERED_DOSSIER', 'NODERED_SELECTION_CONTROL', 'RELEASE_DIR', 'PROGRAM')
     settings = {key: getattr(a, key) for key in keys}
     with (patch.multiple(installed, **settings), patch.object(installed, 'require_administrative_turn'),
           patch.object(a, 'require_administrative_turn')):
         for number, (writer, reader) in enumerate(((installed, a), (a, installed)), 1):
             with self.subTest(writer=writer.__name__, reader=reader.__name__):
                 prior = Path(writer.__file__).read_bytes()
                 replacement = Path(reader.__file__).read_bytes()
                 a.PROGRAM.write_bytes(prior)
                 a.PROGRAM.chmod(0o644)
                 operation = f'{number:032x}'
                 record = {**self.doc, 'operation': operation, 'controller': a.sha(replacement)}
                 data = a.raw(record)
                 (self.package / 'source/controller').write_bytes(replacement)
                 (self.package / 'source/release.json').write_bytes(data)
                 files = [
                     dict(path=str(a.PROGRAM), before=a.live(a.PROGRAM),
                          after=[a.sha(replacement), 0o644, 0, 0], source='controller'),
                     dict(path=str(a.RELEASE_DIR / f'release-{operation}.json'), before=None,
                          after=[a.sha(data), 0o600, 0, 0], source='release.json'),
                 ]
                 parent = self.plan(domain='access', files=files, summary=self.s)
                 base, plan = reader.load(parent)
                 self.assertEqual(writer.run(parent), 'applied')
                 loaded, vote, _ = reader.release_consent(base, plan)
                 self.assertEqual(loaded, record)
                 expected = a.digest([plan, a.c.owner_identities(), a.sha(prior)])
                 self.assertEqual(vote['binding_sha256'], expected)
                 self.assertEqual(reader.rollback(parent), 'rolled_back')
 def test_record_needs_a_stage_and_matching_notice(self):
  parent=a.load(self.parent)[1]
  for change in (dict(package=None,panels=None),dict(package=None),dict(controller='9'*64),dict(profile=None)):
   doc={**self.doc,**change};data=a.raw(doc);self.item.write_bytes(data)
   plan=json.loads(json.dumps(parent));plan['files'][0]['after'][0]=a.sha(data)
   if change==dict(package=None):plan['summary']={'pt-BR':'Sem nada','en':'Nothing'};doc['summary']=plan['summary'];data=a.raw(doc);self.item.write_bytes(data);plan['files'][0]['after'][0]=a.sha(data)
   with self.assertRaises(ValueError):a.release_record(plan)
 def test_window(self):
  # The flow receipt stays bounded by its own admission. Only the consumed
  # administrative decision is honoured beyond its fifteen minutes.
  real=time.time()
  for later,ok in ((4*3600+5,False),(1200,True)):
   for row in (self.receipt,):row['completed_at']=real+later-5
   self.review.update(observed_at=real+later-60,expires_at=real+later+600)
   self.request.update(issued_at=real+later-60,expires_at=real+later+600)
   f=self.root/'owner'/(self.op+'.json');f.unlink()
   with patch.object(a.time,'time',return_value=real+later),patch.object(original.mobile.decide,'__defaults__',(lambda:real+later,None)):
    self.push(self.request)
    if ok:self.assertEqual(self.finish(),'applied')
    else:
     with self.assertRaises(ValueError):self.finish()
 def test_other_controller_transition_keeps_live_release_open_and_reversible(self):
     update = self.plan(domain='access', files=[
         dict(path=str(a.PROGRAM), source='tool.sh', before=a.live(a.PROGRAM),
              after=[a.sha(b'new\n'), 0o644, 0, 0])
     ])
     with patch.object(a, 'check_controller_transition'):
         request = a.ask(update)
     with self.assertRaisesRegex(ValueError, 'controller_release_in_use'):
         a.apply(update, request)
     self.assertEqual(self.finish('package'), 'applied')
     self.assertEqual(self.finish('panels'), 'applied')
     with self.assertRaisesRegex(ValueError, 'controller_release_in_use'):
         a.apply(update, request)
     for ident in (self.ui, self.pkg, self.parent):
         self.assertEqual(a.rollback(ident), 'rolled_back')
 def test_rollback_of_prior_adoption_waits_for_a_later_release(self):
     self.assertEqual(a.rollback(self.parent), 'rolled_back')
     a.PROGRAM.write_bytes(b'legacy fixture\n')
     code = Path(a.__file__).read_bytes()
     (self.package / 'source' / 'current.py').write_bytes(code)
     adoption = self.plan(domain='access', files=[
         dict(path=str(a.PROGRAM), source='current.py', before=a.live(a.PROGRAM),
              after=[a.sha(code), 0o644, 0, 0])
     ])
     self.assertEqual(a.run(adoption), 'applied')
     self.parent = self.reparent(self.doc)
     self.assertEqual(a.run(self.parent), 'applied')
     with self.assertRaisesRegex(ValueError, 'controller_release_in_use'):
         a.rollback(adoption)
     self.assertFalse((a.STATE / adoption / 'rollback-started').exists())
     self.assertEqual(a.rollback(self.parent), 'rolled_back')
     self.assertEqual(a.rollback(adoption), 'rolled_back')
 def test_missing(self):
  with patch.object(a.c,'sealed_json',side_effect=FileNotFoundError):
   with self.assertRaises(FileNotFoundError):self.finish()
  # A receipt completed after its own admission expired proves nothing.
  with patch.dict(self.receipt,completed_at=self.review['expires_at']+1),patch.object(a.time,'time',return_value=time.time()+1000):
   with self.assertRaises(ValueError):self.finish()
 def test_stages_outlive_the_flow_decision_but_not_the_parent_window(self):
  # The owner took his time: package and dashboards must not be split.
  with patch.object(a.time,'time',return_value=time.time()+901):
   self.assertEqual(a.release_consent(*a.load(self.parent))[0],self.doc);a.deployed(self.doc,0)
   self.flows.write_bytes(b'[]')
   with self.assertRaises(ValueError):a.deployed(self.doc,0)
 def test_notice_names_the_exact_plans(self):
  parent=a.load(self.parent)[1]
  for old,new in ((self.doc['package'][:8],'0'*8),('painéis ','painel ')):
   text={k:v.replace(old,new) for k,v in self.s.items()};data=a.raw({**self.doc,'summary':text});self.item.write_bytes(data)
   plan=json.loads(json.dumps(parent));plan['summary']=text;plan['files'][0]['after'][0]=a.sha(data)
   with self.assertRaisesRegex(ValueError,'release_changed'):a.release_record(plan)
 def test_missing_receipt(self):
  for k,v in dict(state='uncertain',collection_error='bad',operation_id='0'*32,context_preservation_verified=False,completed_at=0,plan_sha256='f'*64,after_sha256='a'*64).items():
   with patch.dict(self.receipt,{k:v}):
    with self.assertRaises(ValueError):self.finish()
  for k,v in dict(qualification_pack_manifest_sha256='b'*64,root_policy_sha256='d'*64,expires_at=0).items():
   with patch.dict(self.review,{k:v}):
    with self.assertRaises(ValueError):self.finish()
  self.assertFalse(self.file1.exists())
 def test_drift(self):
  self.flows.write_bytes(b'[]')
  with self.assertRaises(ValueError):self.finish()
 def test_prior_decline(self):
  self.answer='declined'
  self.assertEqual(a.run(self.pkg),'declined')
  with self.assertRaises(ValueError):self.finish()
 def test_failed_package(self):
  self.codes['check']=1
  self.assertEqual(self.finish(),'rolled_back')
  with self.assertRaises(ValueError):self.finish('panels')
  self.assertFalse(self.file1.exists() or self.file2.exists())
if __name__=='__main__':unittest.main(defaultTest=[k for k in ['Release.'+n for n in vars(Release) if n.startswith('test_')]])
