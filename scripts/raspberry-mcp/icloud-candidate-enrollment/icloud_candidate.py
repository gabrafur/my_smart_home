"""Fixed, review-only iCloud registration in the existing durable jobs journal."""
import hashlib
import json
import os
from pathlib import Path
import stat
import time

REGISTER = 'register_icloud_candidate'
CANDIDATE_REVISION = '4f3e00af9578bdd984cba18bac8e62d41510b03a01833e63c5908308313d3755'
PACKAGE = Path('/mnt/data/docker/scripts/raspberry-mcp/icloud-waiting-repair-candidate')
MANIFEST_SHA256 = 'd00176def2357a4f9a8f0351d014400f783a79c689aa6aa72d47841935851634'
SOURCE_COMMIT = '1e9c308524d5ebf311b6736beb10ca7170f7a791'
BRIDGE = 'homeassistant/custom_components/icloud/native_bridge.py'
LIMIT = 65536


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def read_pinned(folder, name, expected):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    with os.fdopen(fd, 'rb') as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > LIMIT:
            raise ValueError('candidate_artifact_invalid')
        raw = source.read(LIMIT + 1)
    if len(raw) > LIMIT or digest(raw) != expected:
        raise ValueError('candidate_artifact_changed')
    return raw


def identity(package=PACKAGE):
    folder = os.open(package, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        manifest = json.loads(read_pinned(folder, 'manifest.json', MANIFEST_SHA256))
        read_pinned(folder, 'icloud-reauth.patch', manifest['patch_sha256'])
        read_pinned(folder, 'icloud-reauth-reverse.patch', manifest['reverse_patch_sha256'])
    finally:
        os.close(folder)
    binding = {k: manifest[k] for k in ('base_commit', 'patch_sha256', 'reverse_patch_sha256')}
    binding.update(source_commit=SOURCE_COMMIT, manifest_sha256=MANIFEST_SHA256)
    return binding, manifest['files'][BRIDGE]


def revision(binding):
    return digest(json.dumps(binding, sort_keys=True, separators=(',', ':')).encode())


def registered(db, expected):
    request = json.dumps({'operation': REGISTER, 'expected_revision': expected}, sort_keys=True)
    return db.execute("SELECT 1 FROM jobs WHERE request=? AND status='succeeded' LIMIT 1",
                      (request,)).fetchone() is not None


def sealed_revision(contract, binding, bridge):
    before = contract.get('baseline')
    after = contract.get('candidate', {}).get('files')
    if (contract.get('source_candidate') != binding or not isinstance(before, dict)
            or not isinstance(after, dict) or before.keys() != after.keys()
            or before.get('native_bridge.py') != bridge['before_sha256']
            or after.get('native_bridge.py') != bridge['after_sha256']):
        return False
    return all(after[name] == value for name, value in before.items() if name != 'native_bridge.py')


def preflight_failure(preview, expected):
    if not isinstance(preview, dict) or preview.get('expected_revision') != expected:
        return 'invalid_preflight_observation'
    for key, reason in (
        ('service_identity_matches', 'container_identity_changed'),
        ('baseline_matches', 'baseline_changed'),
        ('resource_budget_ready', 'host_budget_unavailable'),
        ('proof_output_available', 'proof_output_conflict'),
    ):
        if preview.get(key) is not True:
            return reason
    if preview.get('service_state') != 'running':
        return 'service_not_running'
    pending = preview.get('unresolved_operations')
    if type(pending) is not int or pending != 0:
        return 'unresolved_operation'
    return None


def registration_status():
    try:
        binding, bridge = identity()
    except (ValueError, OSError):
        return None
    if revision(binding) != CANDIDATE_REVISION:
        return None
    return binding, bridge


def observe_proposal(store, key, operation, load_release):
    """Record a review or resolve it to the independently sealed activation."""
    evidence = registration_status()
    result = {'candidate_revision': CANDIDATE_REVISION, 'activation_authorized': False}
    status = 'failed'
    if evidence is None:
        result['category'] = 'candidate_artifacts_unavailable_or_changed'
    elif operation == REGISTER:
        binding, _ = evidence
        result.update(category='candidate_registered_for_review', binding=binding)
        status = 'succeeded'
    elif not registered(store.db, CANDIDATE_REVISION):
        result['category'] = 'candidate_registration_required'
    else:
        binding, bridge = evidence
        try:
            contract, approved = load_release()
        except (ValueError, OSError):
            result['category'] = 'deployment_contract_unavailable'
        else:
            if sealed_revision(contract, binding, bridge):
                return approved
            return CANDIDATE_REVISION
    store.db.execute("UPDATE jobs SET status=?,result=?,finished=? WHERE id=? AND status='running'",
                     (status, json.dumps(result), time.time(), key))
    return None

# Public, closed rejection vocabulary shared with the root preview response.
REVIEW_ERRORS = frozenset(('candidate_preview_pins_missing', 'candidate_preview_pins_invalid',
                           'candidate_baseline_untrusted', 'container_identity_changed',
                           'configuration_mount_changed', 'sealed_container_inspection_failed'))
