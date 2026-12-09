"""Read-only preview of the fixed repair, independently of activation approval."""
import hashlib
import json
import os
import re

from file_transaction import open_dir, parent_fd, read_at
from fixed_runtime import DockerBoundary, PROGRAM, TARGET, public_file

REVISION = '4f3e00af9578bdd984cba18bac8e62d41510b03a01833e63c5908308313d3755'
IMAGE = 'sha256:c9919da0a62f34530d1c640e15c4ec145e86360e22c30d6c55fb59304824f6b6'
BASELINE = '8436941ff8b845e75d081901af8aa3b057fa3cd618e3ffd23127260668d2516e'
REVIEW_ERRORS = frozenset(('candidate_preview_pins_missing', 'candidate_preview_pins_invalid',
                           'candidate_baseline_untrusted', 'container_identity_changed',
                           'configuration_mount_changed', 'sealed_container_inspection_failed'))


def review_inputs():
    try:
        raw = public_file(PROGRAM + '/release/waiting-review.json', limit=1024)
    except FileNotFoundError:
        raise ValueError('candidate_preview_pins_missing') from None
    pins = json.loads(raw)
    if (not isinstance(pins, dict) or pins.keys() != {'revision', 'container_id', 'image'}
            or pins['revision'] != REVISION or pins['image'] != IMAGE
            or not isinstance(pins['container_id'], str)
            or not re.fullmatch('[0-9a-f]{64}', pins['container_id'])):
        raise ValueError('candidate_preview_pins_invalid')
    try:
        raw = public_file(PROGRAM + '/release/review-baseline.json', limit=8192)
    except FileNotFoundError:
        raise ValueError('candidate_baseline_untrusted') from None
    if hashlib.sha256(raw).hexdigest() != BASELINE:
        raise ValueError('candidate_baseline_untrusted')
    return pins, json.loads(raw)


def baseline_matches(target, baseline):
    root = open_dir(target)
    try:
        for name, expected in baseline.items():
            folder, leaf = parent_fd(root, name)
            try:
                raw = read_at(folder, leaf)
            finally:
                os.close(folder)
            if raw is None or hashlib.sha256(raw).hexdigest() != expected:
                return False
    finally:
        os.close(root)
    return True


def preview(engine):
    with engine.lock():
        pins, baseline = review_inputs()
        boundary = DockerBoundary(pins)
        info = boundary.inspect()
        # A new review cannot retire an unresolved operation on an older release.
        pending = engine.db.execute("SELECT count(*) FROM operations WHERE phase NOT IN "
                                    "('verified','contained','rejected')").fetchone()[0]
        return {
            'source': 'fixed_icloud_candidate_review', 'expected_revision': REVISION,
            'production_enabled': False, 'service_state': info['state'],
            'service_identity_matches': True, 'baseline_matches': baseline_matches(TARGET, baseline),
            'resource_budget_ready': boundary.budget(),
            'proof_output_available': boundary.output_available(),
            'unresolved_operations': pending,
            'coverage': ['registered_source', 'pinned_container_and_image', 'review_only',
                         'activation_requires_separate_release_and_interface_confirmation'],
        }
