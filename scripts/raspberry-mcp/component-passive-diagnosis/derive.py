"""Derive a narrow read-only diagnosis from the sealed component provider."""
import hashlib
import json


LOAD = b"  self.anchor,self.factory=module.load(reference['enrollment_sha256']);self.native=sys.modules['continuity_runtime'];self.proposals=sys.modules['continuity_proposals'];self.capacity_module=sys.modules['continuity_capacity']\n"
LOAD_WITH_DIAGNOSIS = b"""  self.effect_block_reason = None
  try:
   self.anchor,self.factory=module.load(reference['enrollment_sha256'])
  except ValueError as error:
   if error.args not in (
       ('standing_legacy_policy_scope_changed',),
       ('standing_dependency_changed',),
       ('continuity_native_task_immutable_scope_changed',),
   ):
    raise
   self.effect_block_reason = error.args[0]
   self.sealed_diagnosis_read = module.read
   return
  self.native=sys.modules['continuity_runtime'];self.proposals=sys.modules['continuity_proposals'];self.capacity_module=sys.modules['continuity_capacity']
"""
ROUTE = b"  a=request['arguments'];name=request['name'];op=a.get('operation_id')\n"
DIAGNOSIS = b"""  if self.effect_block_reason is not None:
   # This projection exposes only fixed capability evidence. All receipt,
   # preparation, verification and effect paths still need the native loader.
   need(name=='maintenance_read' and a.get('view')=='diagnosis'
        and a.get('target_id')==TARGET and op is None
        and a.get('incident') is None and a.get('ack_sha256') is None
        and a.get('ack_nonce') is None, self.effect_block_reason)
   return self.blocked_effect_diagnosis()
"""
METHOD = b""" def blocked_effect_diagnosis(self):
  read=self.sealed_diagnosis_read
  need(self.peer.peer_observer(self.peer.peer_pid)['birth']==self.peer.birth,
       'component_current_peer_changed')
  owner=json.loads(read(Path('/etc/raspberry-maintenance/owner-policy.json'),65536,0o600))
  need(owner.get('component_standing_provider')==self.ref,
       'component_provider_reference_changed')
  need(sha(read(ROOT/'enrollment.json',65536,0o600))==self.ref['enrollment_sha256'],
       'component_anchor_changed')
  activation=json.loads(read(ROOT/'activation.json',65536,0o600))
  need(activation.get('schema')=='component_standing_native_activation_v1'
       and activation.get('enrollment_sha256')==self.ref['enrollment_sha256']
       and activation.get('native_operator_authenticated') is True,
       'component_native_activation_binding')
  return {'source':'Root_registered_component_provider_v1','target_id':TARGET,
          'family':'component_observacao_host_standing_v1','state':'observed',
          'observed_at':time.time(),'age_seconds':0,'collection_error':None,
          'effect_admission':'blocked','effect_block_reason':self.effect_block_reason,
          'execution_proven':False,'functional_recovery_proven':False,'automatic_retry':False,
          'coverage':['authenticated_fixed_scope_diagnosis_only','native_effect_gate_unchanged']}
"""


def digest(body):
    return hashlib.sha256(body).hexdigest()


def replace_once(body, old, new):
    if body.count(old) != 1 or new in body:
        raise ValueError('unexpected component provider baseline')
    return body.replace(old, new, 1)


def derive(provider, owner):
    candidate = replace_once(provider, LOAD, LOAD_WITH_DIAGNOSIS)
    candidate = replace_once(candidate, b" def route(self,request):\n",
                             METHOD + b" def route(self,request):\n")
    candidate = replace_once(candidate, ROUTE, ROUTE + DIAGNOSIS)
    compile(candidate, 'component_provider.py', 'exec')
    policy = json.loads(owner)
    if policy['core_sources']['component_provider.py'] != digest(provider):
        raise ValueError('component provider pin differs from reviewed baseline')
    policy['core_sources']['component_provider.py'] = digest(candidate)
    proposed_owner = replace_once(owner, digest(provider).encode(), digest(candidate).encode())
    if json.loads(proposed_owner) != policy:
        raise ValueError('owner policy changed beyond the component provider pin')
    return candidate, proposed_owner
