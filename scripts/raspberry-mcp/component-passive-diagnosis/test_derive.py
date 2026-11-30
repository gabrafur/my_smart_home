import json
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import derive


BASELINE = b"""import json, sys, time
from pathlib import Path
from hashlib import sha256
ROOT = Path('/synthetic/component')
TARGET = 'synthetic'
sha = lambda body: sha256(body).hexdigest()
def need(value, reason):
 if not value: raise ValueError(reason)
class Provider:
 def __init__(self,module,reference,peer):
  self.ref=reference
  self.peer=peer
""" + derive.LOAD + b"""  self.loaded=True
 def route(self,request):
""" + derive.ROUTE + b"""  return self.loaded
"""


class PassiveDiagnosisTest(unittest.TestCase):
    def setUp(self):
        self.owner = {'core_sources': {'component_provider.py': derive.digest(BASELINE)},
                      'approval_required': True}
        candidate, proposed = derive.derive(BASELINE, json.dumps(self.owner).encode())
        self.projection = {}
        exec(candidate, self.projection)
        self.policy = json.loads(proposed)
        self.policy['core_sources']['component_provider.py'] = derive.digest(BASELINE)
        self.reference = {'enrollment_sha256': derive.digest(b'pinned')}
        self.peer = SimpleNamespace(peer_pid=5, birth='100',
                                    peer_observer=lambda _: {'birth': '100'})
        self.approved = True
        self.reads = []

    def read(self, path, limit, mode):
        self.assertEqual(mode, 0o600)
        self.reads.append(path.name)
        if path.name == 'owner-policy.json':
            return json.dumps({'component_standing_provider': self.reference}).encode()
        if path.name == 'enrollment.json':
            return b'pinned'
        return json.dumps({'native_operator_authenticated': self.approved,
                           'schema': 'component_standing_native_activation_v1',
                           **self.reference}).encode()

    def make(self, reason):
        def blocked(_):
            raise ValueError(reason)
        return self.projection['Provider'](SimpleNamespace(load=blocked, read=self.read),
                                           self.reference, self.peer)

    def request(self, name='maintenance_read', **changes):
        arguments = dict(view='diagnosis', target_id='synthetic', operation_id=None, incident=None)
        return dict(name=name, arguments={**arguments, **changes})

    def test_only_exact_provider_pin_changes(self):
        self.assertEqual(self.policy, self.owner)

    def test_known_drift_has_passive_evidence_and_blocks_all_other_routes(self):
        reason = 'continuity_native_task_immutable_scope_changed'
        provider = self.make(reason)
        result = provider.route(self.request())
        self.assertEqual(result['state'], 'observed')
        self.assertEqual(result['effect_admission'], 'blocked')
        self.assertEqual(result['effect_block_reason'], reason)
        self.assertFalse(result['execution_proven'])
        self.assertEqual(self.reads, ['owner-policy.json', 'enrollment.json', 'activation.json'])
        cases = [self.request('maintenance_apply'), self.request('maintenance_prepare'),
                 self.request(view='operation'), self.request(view='verification'),
                 self.request(target_id='foreign'), self.request(operation_id='foreign'),
                 self.request(incident={}), self.request(ack_nonce='foreign')]
        for request in cases:
            with self.subTest(request=request), self.assertRaisesRegex(ValueError, reason):
                provider.route(request)
        self.assertEqual(len(self.reads), 3)

    def test_other_loader_failures_and_changed_peer_or_activation_stay_closed(self):
        with self.assertRaisesRegex(ValueError, 'standing_anchor_changed'):
            self.make('standing_anchor_changed')
        provider = self.make('standing_legacy_policy_scope_changed')
        self.approved = False
        with self.assertRaisesRegex(ValueError, 'component_native_activation_binding'):
            provider.route(self.request())
        self.peer.birth = '101'
        with self.assertRaisesRegex(ValueError, 'component_current_peer_changed'):
            provider.route(self.request())

    def test_derivation_rejects_foreign_policy_pin(self):
        owner = {'core_sources': {'component_provider.py': '0' * 64}}
        with self.assertRaisesRegex(ValueError, 'pin differs'):
            derive.derive(BASELINE, json.dumps(owner).encode())

    def test_healthy_native_loader_keeps_the_original_routes(self):
        native_modules = dict.fromkeys(
            ('continuity_runtime', 'continuity_proposals', 'continuity_capacity'), object())
        loader = SimpleNamespace(load=lambda _: (object(), object()))
        with patch.dict(sys.modules, native_modules):
            provider = self.projection['Provider'](loader, self.reference, self.peer)
        self.assertTrue(provider.route(self.request('maintenance_prepare')))
        self.assertEqual(self.reads, [])
