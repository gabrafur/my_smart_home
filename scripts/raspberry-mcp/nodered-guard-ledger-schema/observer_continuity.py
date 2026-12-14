"""Reproduce the sealed Node-RED observer from separately reviewed inputs."""

import json
import re

from derive import need, sha, swap


SHA256 = re.compile(r'[0-9a-f]{64}')
OBSERVER_NAME = 'executor_observer.py'
GUARD_NAME = 'native_guard.py'
GUARD_ANCHOR = b"LOCKS = ('/tmp/my-smart-home-public-validation.lock',"
GUARD_OBSERVER = b"EXISTING_SOURCES['executor_observer.py'] = ROOT / 'executor_observer_zigbee.py'\n"
DEPLOYMENT_ANCHOR = b'  with readonly_db(self.deployment_journal,self.owner)as db:'
PREDECESSOR_ANCHOR = b"    need(isinstance(spec,dict)and prior['id']==spec.get('predecessor_operation_id')"
JOBS_ANCHOR = b"   rows=[dict(r)for r in db.execute('SELECT request,status FROM jobs')]"
JOBS_ADMISSION = b"request.get('operation')in allowed and row['status']in terminal"


def derive_observer_continuity(before, *, reviewed_observer, approved_revision, historical_link, terminal_registrations):
    """Return source bytes and dependent pins without touching live state.

    The reviewed digests bind the actual installation privately. The native
    guard still checks its shared locks and verifies the original journal rows.
    """
    need(set(before) == {'observer', 'guard', 'admin_policy', 'admin_unit'} and all(
        type(body) is bytes and 0 < len(body) <= 1048576 for body in before.values()), 'fixed_inputs_required')
    need(all(type(pin) is str and SHA256.fullmatch(pin) for pin in
             (reviewed_observer, approved_revision, historical_link, terminal_registrations)), 'reviewed_digest_required')
    need(sha(before['observer']) == reviewed_observer, 'reviewed_observer_changed')
    approval = f"""  approval=read_json('/var/lib/raspberry-mcp-deploy/approved.json',self.owner)
  need(revision==approval.get('approved_revision')=='{approved_revision}','deployment_contract_unconfirmed')
  historical=read_json('/var/lib/raspberry-icloud-release-contract/before/50-activation.json',self.owner)
  need(digest(historical)=='{historical_link}','historical_deployment_link_unconfirmed')
""".encode()
    predecessor = b"""    selected=historical if prior['id']==historical['correction']['predecessor_operation_id'] else contract
    spec=selected.get('correction');revision=digest(selected)
"""
    registrations = f"""   rows=[dict(r)for r in db.execute('SELECT id,request,status FROM jobs')]
   records=[tuple(r) for r in db.execute("SELECT id,key,request,status,created,started,finished,result,attempts FROM jobs WHERE json_extract(request,'$.operation')='register_icloud_candidate' ORDER BY id LIMIT 3")]
   need(len(records)==2 and digest(records)=='{terminal_registrations}','durable_effect_busy_or_uncertain')
   verified=set()
   for identity,key,request,status,created,started,finished,result,attempts in records:
    reply=json.loads(result)
    need(attempts==1 and finished is not None and ((status=='failed' and reply.get('category')=='operation_not_allowed') or
         (status=='succeeded' and reply.get('category')=='candidate_registered_for_review' and reply.get('activation_authorized') is False)), 'durable_effect_terminal_outcome_unconfirmed')
    verified.add(identity)
   need(len(verified)==2,'durable_effect_busy_or_uncertain')""".encode()
    restricted = (b"(request.get('operation')in allowed or (request.get('operation')=='register_icloud_candidate'"
                  b" and row['id'] in verified)) and row['status']in terminal")
    observer = before['observer']
    for anchor, replacement in ((DEPLOYMENT_ANCHOR, approval + DEPLOYMENT_ANCHOR),
                                (PREDECESSOR_ANCHOR, predecessor + PREDECESSOR_ANCHOR),
                                (JOBS_ANCHOR, registrations), (JOBS_ADMISSION, restricted)):
        observer = swap(observer, anchor, replacement, 1, 'observer_source_drift')
    compile(observer, OBSERVER_NAME, 'exec')

    guard = swap(before['guard'], GUARD_ANCHOR, GUARD_OBSERVER + GUARD_ANCHOR, 1, 'guard_source_drift')
    compile(guard, GUARD_NAME, 'exec')
    policy = json.loads(before['admin_policy'])
    guard_pins = policy['native_guard_producer']
    observer_pins = guard_pins['existing_executor_source_sha256']
    need(guard_pins['source_sha256'] == policy['sources'][GUARD_NAME] == sha(before['guard'])
         and observer_pins[OBSERVER_NAME] == reviewed_observer, 'policy_source_drift')
    observer_pins[OBSERVER_NAME] = sha(observer)
    guard_pins['source_sha256'] = policy['sources'][GUARD_NAME] = sha(guard)
    policy_bytes = json.dumps(policy, sort_keys=True, separators=(',', ':')).encode() + b'\n'
    unit = swap(before['admin_unit'], sha(before['admin_policy']).encode(), sha(policy_bytes).encode(), 1,
                'unit_policy_drift')
    return {'observer': observer, 'guard': guard, 'admin_policy': policy_bytes, 'admin_unit': unit}
