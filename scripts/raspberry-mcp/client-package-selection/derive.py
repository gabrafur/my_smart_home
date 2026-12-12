"""Derive a package-selection compatibility fix for the sealed Root operator."""

import hashlib
import json


GUARD = '''def scoped_client_package_selection(before, after, capsule):
 if {'resume_fence_sha256','source_refresh'}&set(capsule):
  return False
 if capsule.get('kind')!='admit' or [row['slot'] for row in capsule.get('files',[])]!=['owner_policy']:
  return False
 required=OWNER_KEYS|{SC_GRANT,'owner_revoked','emergency_revoked'}
 retained={'component_standing_provider','prepared_corrective_release_provider'}
 if not set(before)&retained or not required<=set(before)<=required|retained or set(after)!=set(before):
  return False
 if before['owner_revoked'] is not False or before['emergency_revoked'] is not False:
  return False
 if canonical({k:v for k,v in after.items() if k!='package_for_target'})!=canonical(
     {k:v for k,v in before.items() if k!='package_for_target'}):
  return False
 grant=sc_grant(before[SC_GRANT])
 targets=grant['target_ids']
 if (not sc_active(grant) or capsule['approved_target_ids']!=targets
     or capsule['owner_confirmation_sha256']!=grant['owner_confirmation_sha256']
     or before['interface_policy'].get(SC_GRANT)!=grant
     or before['interface_policy'].get('client_confirmation_enforcement_preserved')is not True):
  return False
 target,=targets
 if not sc_target(before['core_registry']['targets'].get(target)):
  return False
 old,new=before['package_for_target'],after['package_for_target']
 target_changes(old,new,set(targets))
 return set(old)==set(new) and target in old and new[target]!=old[target] and all(
  type(value)is str and ID.fullmatch(value) for value in new.values())


def verify_scoped_client_package_selection(backend, policy, capsule, now):
 target,=capsule['approved_target_ids']
 need(sc_grant_for(policy,backend.enrollment,target) is not None
      and not os.path.lexists('/var/lib/raspberry-maintenance-install/client-lifecycle/revoke-fence.json'),
      'scoped_client_selection_not_admitted')
 need(backend.client_policy_inactive(now),'inactive_client_baseline_required')
 package_id=policy['package_for_target'][target]
 package=backend.packages().get(package_id)
 need(type(package)is dict and package.get('package_id')==package_id and package.get('kind')==SC_FAMILY
      and package.get('required_gate')=='root_native_installation_v1' and clock(package.get('expires_at'))
      and now<package['expires_at'],'fresh_enrolled_client_package_required')
 files=package['files']
 need(len(files)==len(SC_SLOTS) and {row['slot'] for row in files}==SC_SLOTS,'scoped_client_package_slots_changed')
 for row in files:
  path=Path(SC_PATHS[row['slot']])
  need(sha(backend.reader(path,1048576))==row['before_sha256'],'inactive_client_source_baseline_changed')


'''

FUNCTION = 'def validate_delta(slot,b,a,c,now,administrative_end=0,derived_source_hashes=None):\n'
BRANCH = " if slot=='owner_policy':\n  need(set(b)in(OWNER_KEYS,OWNER_KEYS|{SC_GRANT,'owner_revoked','emergency_revoked'})"
PREPARE = 'validate_delta(slot,old,new,c,self.clock(),administrative_end,pins);before[slot],after[slot]=raw,canonical(new)+b\'\\n\'\n'
PREPARE_SCOPED = '''validate_delta(slot,old,new,c,self.clock(),administrative_end,pins)
   if slot=='owner_policy' and scoped_client_package_selection(old,new,c):
    verify_scoped_client_package_selection(self.backend,new,c,self.clock())
   before[slot],after[slot]=raw,canonical(new)+b'\\n'
'''


def sha256(raw):
    return hashlib.sha256(raw).hexdigest()


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':')).encode()


def replace_pin(manifest, slot, old, new):
    pins = [row for row in manifest['files'] if row['slot'] == slot]
    if len(pins) != 1 or pins[0]['after_sha256'] != sha256(old):
        raise ValueError('owner_admit_source_pin_changed')
    pins[0]['after_sha256'] = sha256(new)


def bootstrap_digest(manifest):
    return sha256(canonical({key: manifest[key] for key in ('files', 'expires_at')}))


def derive(before):
    """Patch one selection path and its two existing source pins."""
    source = before['owner_admit'].decode()
    if any(source.count(anchor) != 1 for anchor in (FUNCTION, BRANCH, PREPARE)) or 'def scoped_client_package_selection(' in source:
        raise ValueError('owner_admit_source_anchor_changed')
    patched = source.replace(FUNCTION, GUARD + FUNCTION, 1).replace(
        BRANCH, BRANCH.replace('\n', '\n  if scoped_client_package_selection(b,a,c):return\n', 1), 1).replace(PREPARE, PREPARE_SCOPED, 1)
    compile(patched, '<owner_admit candidate>', 'exec')
    updated = patched.encode()
    catalogue = json.loads(before['catalogue_manifest'])
    bootstrap = json.loads(before['bootstrap_manifest'])
    if bootstrap['manifest_sha256'] != bootstrap_digest(bootstrap):
        raise ValueError('bootstrap_manifest_digest_changed')
    for manifest in (catalogue, bootstrap):
        replace_pin(manifest, 'owner_admit', before['owner_admit'], updated)
    catalogue_raw = canonical(catalogue) + b'\n'
    replace_pin(bootstrap, 'catalogue_manifest', before['catalogue_manifest'], catalogue_raw)
    bootstrap['manifest_sha256'] = bootstrap_digest(bootstrap)
    return {'owner_admit': updated, 'catalogue_manifest': catalogue_raw,
            'bootstrap_manifest': canonical(bootstrap) + b'\n'}
