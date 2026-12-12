import copy
import json
from pathlib import Path
import re
from types import SimpleNamespace
import unittest

import derive


OWNER = 'a' * 64
TARGET = 'b' * 32
OTHER_TARGET = 'c' * 32
CURRENT = 'd' * 32
REPLACEMENT = 'e' * 32

LEGACY = (derive.FUNCTION + derive.BRANCH + ",'owner_policy_schema')\n\n"
          "class OwnerAdmit:\n def prepare(self):\n  for row in {}:\n   " + derive.PREPARE)


def fixture():
    body = LEGACY.encode()
    catalogue = {'schema_version': 1, 'state': 'prepared',
                 'files': [{'slot': 'owner_admit', 'after_sha256': derive.sha256(body)}]}
    cat_raw = derive.canonical(catalogue) + b'\n'
    bootstrap = {'expires_at': 1, 'owner_authorization_sha256': OWNER,
                 'files': [*catalogue['files'], {'slot': 'catalogue_manifest',
                                                'after_sha256': derive.sha256(cat_raw)}]}
    bootstrap['manifest_sha256'] = derive.bootstrap_digest(bootstrap)
    return {'owner_admit': body, 'catalogue_manifest': cat_raw,
            'bootstrap_manifest': derive.canonical(bootstrap) + b'\n'}


def reject_unless(condition, reason):
    if not condition:
        raise ValueError(reason)


def target_changes(before, after, targets):
    for key in set(before) | set(after):
        reject_unless(key in targets or before.get(key) == after.get(key), 'foreign_target_change')


class SelectionTests(unittest.TestCase):
    def setUp(self):
        self.before = {'client_runtime_standing': {'target_ids': [TARGET], 'owner_confirmation_sha256': OWNER,
                                                    'enabled': True},
                       'owner_revoked': False, 'emergency_revoked': False,
                       'component_standing_provider': {'enabled': True},
                       'prepared_corrective_release_provider': {'configured': True},
                       'package_for_target': {TARGET: CURRENT, OTHER_TARGET: CURRENT},
                       'core_registry': {'targets': {TARGET: {'family': 'mcp_runtime'},
                                                     OTHER_TARGET: {'operations': ['component_repair']}}}}
        self.before['interface_policy'] = {'client_runtime_standing': self.before['client_runtime_standing'],
                                            'client_confirmation_enforcement_preserved': True}
        self.after = copy.deepcopy(self.before)
        self.after['package_for_target'][TARGET] = REPLACEMENT
        self.capsule = {'kind': 'admit', 'approved_target_ids': [TARGET],
                        'files': [{'slot': 'owner_policy'}], 'owner_confirmation_sha256': OWNER}
        self.slots = {'client_events_worker', 'client_continuation_policy',
                      'client_frontend_projection', 'client_repair_projection'}
        namespace = dict(OWNER_KEYS={'package_for_target', 'core_registry', 'interface_policy'},
                         SC_GRANT='client_runtime_standing', SC_FAMILY='client_workspace_continuation_v2',
                         SC_SLOTS=self.slots, SC_PATHS={slot: '/fixture/' + slot for slot in self.slots},
                         sc_grant=lambda value: value, sc_active=lambda value: value['enabled'],
                         sc_grant_for=lambda policy, enrollment, target: enrollment,
                         os=SimpleNamespace(path=SimpleNamespace(lexists=lambda _: False)),
                         sc_target=lambda value: value.get('family') == 'mcp_runtime',
                         ID=re.compile(r'[a-f0-9]{32}'), target_changes=target_changes,
                         need=reject_unless, sha=derive.sha256, canonical=derive.canonical,
                         Path=Path, clock=lambda value: type(value) is int)
        exec(compile(derive.GUARD, '<reviewed compatibility source>', 'exec'), namespace)
        self.select = namespace['scoped_client_package_selection']
        self.verify = namespace['verify_scoped_client_package_selection']

    def test_scoped_selection_preserves_other_targets_and_providers(self):
        self.assertTrue(self.select(self.before, self.after, self.capsule))
        self.assertFalse(self.select(self.before, self.before, self.capsule))
        self.after['package_for_target'][OTHER_TARGET] = REPLACEMENT
        with self.assertRaisesRegex(ValueError, 'foreign_target_change'):
            self.select(self.before, self.after, self.capsule)

    def test_extra_authority_or_another_slot_cannot_use_this_path(self):
        for key in ('core_registry', 'interface_policy', 'component_standing_provider',
                    'prepared_corrective_release_provider', 'client_runtime_standing', 'owner_revoked'):
            changed = {**self.after, key: {}}
            self.assertFalse(self.select(self.before, changed, self.capsule), key)
        self.assertFalse(self.select(self.before, self.after, {**self.capsule, 'owner_confirmation_sha256': CURRENT}))
        self.assertFalse(self.select(self.before, self.after, {**self.capsule, 'approved_target_ids': [TARGET, OTHER_TARGET]}))
        self.assertFalse(self.select(self.before, self.after, {**self.capsule, 'files': [{'slot': 'installer_enrollment'}]}))
        self.assertFalse(self.select(self.before, self.after, {**self.capsule, 'kind': 'revoke'}))
        self.assertFalse(self.select(self.before, self.after, {**self.capsule, 'resume_fence_sha256': OWNER}))
        changed = {**self.after, 'component_standing_provider': {'enabled': 1}}
        self.assertFalse(self.select(self.before, changed, self.capsule))

    def test_selection_needs_inactive_base_and_fresh_registered_package(self):
        package = {'package_id': REPLACEMENT, 'expires_at': 20, 'kind': 'client_workspace_continuation_v2',
                   'required_gate': 'root_native_installation_v1', 'files': [
                       {'slot': slot, 'before_sha256': derive.sha256(slot.encode())} for slot in self.slots]}
        io = SimpleNamespace(client_policy_inactive=lambda now: True, enrollment={'enabled': True},
                             packages=lambda: {REPLACEMENT: package}, reader=lambda path, limit: path.name.encode())
        self.verify(io, self.after, self.capsule, 10)
        with self.assertRaisesRegex(ValueError, 'fresh_enrolled_client_package_required'):
            self.verify(io, self.after, self.capsule, 20)
        io.reader = lambda path, limit: b'foreign source'
        with self.assertRaisesRegex(ValueError, 'inactive_client_source_baseline_changed'):
            self.verify(io, self.after, self.capsule, 10)
        io.client_policy_inactive = lambda now: False
        with self.assertRaisesRegex(ValueError, 'inactive_client_baseline_required'):
            self.verify(io, self.after, self.capsule, 10)
        io.enrollment = None
        with self.assertRaisesRegex(ValueError, 'scoped_client_selection_not_admitted'):
            self.verify(io, self.after, self.capsule, 10)

    def test_derive_moves_only_the_selector_pins_and_validates_their_base(self):
        before = fixture()
        result = derive.derive(before)
        self.assertIn(b'verify_scoped_client_package_selection(self.backend', result['owner_admit'])
        cat = json.loads(result['catalogue_manifest'])
        boot = json.loads(result['bootstrap_manifest'])
        self.assertEqual(cat['files'][0]['after_sha256'], derive.sha256(result['owner_admit']))
        self.assertEqual(boot['files'][1]['after_sha256'], derive.sha256(result['catalogue_manifest']))
        self.assertEqual(boot['manifest_sha256'], derive.bootstrap_digest(boot))
        self.assertEqual(boot['owner_authorization_sha256'], OWNER)
        with self.assertRaisesRegex(ValueError, 'owner_admit_source_pin_changed'):
            derive.derive({**before, 'owner_admit': before['owner_admit'] + b'\n'})


if __name__ == '__main__':
    unittest.main()
