import sys,tempfile,unittest,json
from pathlib import Path
from unittest.mock import patch
from test_expired_observation import c, Store, fingerprint
class Broad(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.s=Store(str(Path(self.tmp.name)/'jobs.sqlite3'));self.t='a'*32;self.thread='aaaaaaaa-0000-0000-0000-000000000000'
  self.s.db.execute('INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?)',(self.t,'ordinary','a'*64,self.thread,'created',1,1,1))
  self.g={'schema':'eva_broad_task_profile_v1','enabled':True,'revoked':False,'lease_kind':'persistent_revocable','scope':'registered_tasks_in_eva_project','owner_approval_sha256':c.BROAD_OWNER_SHA256,'profile':{'sandbox':'danger-full-access','approvalPolicy':'on-request','approvalsReviewer':'user','cwd':'/mnt/data/docker'},**{k:True for k in ('mandatory_interface_confirmations','preserve_existing_ids','exclude_legacy_admin','exclude_unregistered_references')}}
  self.p={'schema':'raspberry-task-policy-v2','broad_task_profile':self.g};self.q={'mode':'send','thread_id':self.thread,'operation_id':'b'*32,'text':'work'};self.payload={'operation_id':'b'*32,'task_id':self.t}
 def tearDown(self):self.s.close();self.tmp.cleanup()
 def test_exact_grant(self):self.assertIs(c.broad_grant(self.p,True),self.g)
 def test_scope_tamper_refused(self):
  self.g['profile']['approvalPolicy']='never'
  with self.assertRaises(ValueError):c.broad_grant(self.p)
 def test_revocation_preserves_read_contract(self):
  self.g['revoked']=True;self.assertIs(c.broad_grant(self.p),self.g)
  with self.assertRaisesRegex(ValueError,'revoked'):c.broad_grant(self.p,True)
 def test_ledger_bound_profile(self):self.assertEqual(c.bind_profile(self.q,self.s,self.p,self.payload)['profile'],'eva_broad')
 def test_unknown_thread_does_not_inherit(self):
  q={**self.q,'thread_id':'bbbbbbbb-0000-0000-0000-000000000000'};self.assertNotIn('profile',c.bind_profile(q,self.s,self.p,self.payload))
 def test_old_admin_not_reopened(self):
  self.s.db.execute("UPDATE tasks SET task_key='eva-admin-historical'")
  with self.assertRaisesRegex(ValueError,'separate_review'):c.bind_profile(self.q,self.s,self.p,self.payload)
 def test_workspace_owned_reference_uses_ledger(self):
  q={'mode':'workspace_message_preflight','thread_id':self.thread};bound=c.bind_profile(q,self.s,self.p,self.payload)
  self.assertEqual(bound['profile'],'eva_broad');self.assertIsNone(bound['broad_active_turn'])
 def test_intent_precedes_rpc_and_confirmed_same_id_not_replayed(self):
  def rpc(*args):
   self.assertEqual(self.s.db.execute('SELECT state FROM profile_transitions').fetchone()[0],'intent');return {'broad_profile_verified':True,'turn_id':self.thread}
  with patch.object(c,'rpc',side_effect=rpc)as call:
   one=c.profile_rpc(self.q,self.s,self.p,self.payload,{},{});two=c.profile_rpc(self.q,self.s,self.p,self.payload,{},{})
   self.assertEqual(one,two);self.assertEqual(call.call_count,1)
 def test_failure_preserves_unknown_blocks_next_resume(self):
  with patch.object(c,'rpc',side_effect=RuntimeError('uncertain'))as call:
   with self.assertRaises(RuntimeError):c.profile_rpc(self.q,self.s,self.p,self.payload,{},{})
   with self.assertRaises(ValueError):c.profile_rpc(self.q,self.s,self.p,self.payload,{},{})
   self.assertEqual(call.call_count,1)
 def test_required_readback_missing_is_unknown(self):
  with patch.object(c,'rpc',return_value={'turn_id':self.thread}):
   with self.assertRaisesRegex(ValueError,'readback'):c.profile_rpc(self.q,self.s,self.p,self.payload,{},{})
  self.assertEqual(self.s.db.execute('SELECT state FROM profile_transitions').fetchone()[0],'uncertain')
 def test_revoke_blocks_cached_effect_receipt_route(self):
  with patch.object(c,'rpc',return_value={'broad_profile_verified':True}):c.profile_rpc(self.q,self.s,self.p,self.payload,{},{})
  self.g['revoked']=True
  with self.assertRaisesRegex(ValueError,'revoked'):c.profile_rpc(self.q,self.s,self.p,self.payload,{},{})

 def bound_creation(self):
  self.s.db.execute('INSERT INTO creation_results VALUES(?,?)',('binding:'+self.t,json.dumps({
   'binding':'eva_project_v1','project_id':'fake-eva','project_name':'Raspberry — Eva',
   'project_root':'/mnt/data/docker','verified':1,'verified_at':1})))
  transition='c'*32
  self.s.begin_profile_transition(transition,self.t,None,fingerprint(self.g),'create')
  self.s.finish_profile_transition(transition,'confirmed',{'thread_id':self.thread,'broad_profile_verified':True})
  return self.q | {'project_binding_required':True}

 def test_registered_profile_requires_original_grant(self):
  request=self.bound_creation()
  self.assertEqual(c.bind_profile(request,self.s,self.p,self.payload)['profile'],'eva_broad')
  with self.assertRaisesRegex(ValueError,'task_profile_authorization_changed'):
   c.bind_profile(request,self.s,{'schema':'raspberry-task-policy-v2'},self.payload)

 def test_restricted_registration_cannot_be_promoted(self):
  request=self.q | {'project_binding_required':True}
  self.assertEqual(c.bind_profile(request,self.s,self.p,self.payload),request)

 def test_revoked_grant_refuses_before_any_rpc(self):
  self.bound_creation()
  self.g['revoked']=True
  incoming={**self.payload,'text':'Read the synthetic service state.'}
  with patch.object(c,'rpc') as native:
   row=self.s.send(incoming,lambda q:c.profile_rpc(q,self.s,self.p,incoming,{},{}),
      lambda *_:None,lambda:None)
   native.assert_not_called()
  self.assertEqual(row['state'],'not_dispatched')
  self.assertEqual(json.loads(row['result'])['reason'],'broad_task_profile_revoked')

 def test_historical_preflight_refusal_requires_reconciliation_before_new_send(self):
  request=self.bound_creation()
  original='1'*32
  preflight='2'*32
  self.s.begin_profile_transition(preflight,original,self.thread,fingerprint(self.g),'send_preflight')
  self.s.finish_profile_transition(preflight,'uncertain',None)
  result=c.no_dispatch('thread_profile_changed')
  self.s.db.execute('INSERT INTO sends VALUES(?,?,?,?,?,?,?,?,?)',
   (original,self.t,'0'*64,'not_dispatched',None,1,1,json.dumps(result),0))
  with patch.object(c,'rpc') as native:
   with self.assertRaisesRegex(ValueError,'broad_profile_uncertain_observe_same_operation'):
    c.profile_rpc(request,self.s,self.p,self.payload,{},{})
   native.assert_not_called()
  self.s.reconcile(original,fingerprint(result))
  with patch.object(c,'rpc',return_value={'broad_profile_verified':True,'turn_id':self.thread}) as native:
   c.profile_rpc(request,self.s,self.p,self.payload,{},{})
   self.assertEqual(native.call_count,1)
  self.assertEqual(self.s.row('sends',original)['state'],'not_dispatched')
  self.assertEqual(self.s.db.execute('SELECT state FROM profile_transitions WHERE id=?',(preflight,)).fetchone()[0],
                   'uncertain')

 def test_lost_ack_is_observed_through_same_operation_without_dispatch_retry(self):
  self.bound_creation()
  incoming={**self.payload,'text':'Read the synthetic service state.'}
  dispatches=[]
  def native(req,*_):
   if req['mode']=='send_preflight':return {'broad_profile_verified':True}
   self.assertEqual(req['mode'],'send')
   dispatches.append(req['operation_id'])
   raise TimeoutError('synthetic acknowledgement lost')
  def invoke(q):return c.profile_rpc(q,self.s,self.p,incoming,{},{})
  with patch.object(c,'rpc',side_effect=native):
   result=self.s.send(incoming,invoke,lambda *_:None,lambda:None)
   self.assertEqual(result['state'],'send_unknown')
   self.assertEqual(self.s.observe(incoming['operation_id'],invoke)['state'],'send_unknown')
  self.assertEqual(dispatches,[incoming['operation_id']])

 def test_final_profile_check_persists_zero_dispatch_refusal(self):
  self.bound_creation()
  incoming={**self.payload,'text':'Read the synthetic service state.'}
  refusal=c.no_dispatch('thread_profile_unconfirmed')
  with patch.object(c,'rpc',side_effect=[{'broad_profile_verified':True},refusal]) as native:
   result=self.s.send(incoming,lambda q:c.profile_rpc(q,self.s,self.p,incoming,{},{}),
      lambda *_:None,lambda:None)
  self.assertEqual([call.args[0]['mode'] for call in native.call_args_list],['send_preflight','send'])
  self.assertTrue(all(call.args[0]['registered_resume'] is True for call in native.call_args_list))
  self.assertEqual(result['state'],'not_dispatched')
  self.assertEqual(json.loads(result['result']),refusal)
  self.assertIsNone(result['turn'])

if __name__=='__main__':unittest.main()
