import hashlib
import json
from pathlib import Path
import unittest

import derive as d
from observer_continuity import derive_observer_continuity

LEGACY = b"            'repair_receipts': 'id task result_hash result ack'},\n"
GUARD = (b"SCHEMAS = {\n"
         b" 'task': {'tasks': 'id task_key spec_hash thread state created updated reconciled',\n"
         b"          'audit': 'seq id state at', 'creation_results': 'id result',\n"
         b"          'result_checkpoints': 'id result_hash terminal_state reply_available recorded'},\n"
         b" 'legacy': {'jobs': 'id thread intent state created updated attempts turn result',\n"
         b"            'repair_receipts': 'id task result_hash result ack'},\n}\n")
NEW = {'history_refs': 'kind id version',
       'profile_transitions': 'id operation thread grant_sha256 mode state receipt created updated'}


def sha(body):
    return hashlib.sha256(body).hexdigest()


def fixture(guard=GUARD):
    policy = json.dumps({'sources': {'native_guard.py': sha(guard), 'engine.py': 'e' * 64},
                         'native_guard_producer': {'source_sha256': sha(guard)}, 'grants': ['x']},
                        indent=2).encode()
    unit = b'[Service]\nEnvironment=POLICY_SHA256=' + sha(policy).encode() + b'\n'
    return {'guard': guard, 'admin_policy': policy, 'admin_unit': unit}


class DeriveTests(unittest.TestCase):
    def test_adds_tables_and_moves_only_dependent_pins(self):
        before = fixture()
        after = d.derive(before, NEW)
        namespace = {}
        exec(after['guard'], namespace)
        self.assertEqual(set(namespace['SCHEMAS']['task']),
                         {'tasks', 'audit', 'creation_results', 'result_checkpoints', *NEW})
        self.assertEqual(namespace['SCHEMAS']['task']['history_refs'], 'kind id version')
        self.assertEqual(namespace['SCHEMAS']['legacy']['repair_receipts'], 'id task result_hash result ack')
        policy = json.loads(after['admin_policy'])
        self.assertEqual(policy['sources']['native_guard.py'], sha(after['guard']))
        self.assertEqual(policy['native_guard_producer']['source_sha256'], sha(after['guard']))
        self.assertEqual(policy['sources']['engine.py'], 'e' * 64)
        self.assertIn(sha(after['admin_policy']).encode(), after['admin_unit'])

    def test_refuses_drifted_baseline_or_repeat(self):
        before = fixture()
        with self.assertRaisesRegex(ValueError, 'table_already_admitted'):
            d.derive(d.derive(before, NEW) | {}, NEW)  # guard already admits them; pins checked later
        drifted = dict(before, admin_policy=before['admin_policy'].replace(sha(GUARD).encode(), b'0' * 64, 1))
        with self.assertRaisesRegex(ValueError, 'admin_policy_baseline'):
            d.derive(drifted, NEW)
        with self.assertRaisesRegex(ValueError, 'guard_task_schema_anchor'):
            d.derive(fixture(GUARD.replace(b'reply_available', b'reply')), NEW)

    def test_legacy_growth_moves_only_dependent_pins(self):
        after = d.derive_legacy(fixture(), 'id task result_hash result ack created archive_hash terminal_state',
                                'id request_hash state result created')
        namespace = {}
        exec(after['guard'], namespace)
        legacy = namespace['SCHEMAS']['legacy']
        self.assertEqual(legacy['repair_receipts'].split()[-3:], ['created', 'archive_hash', 'terminal_state'])
        self.assertEqual(legacy['repair_resume_receipts'], 'id request_hash state result created')
        self.assertEqual(json.loads(after['admin_policy'])['sources']['native_guard.py'], sha(after['guard']))
        with self.assertRaisesRegex(ValueError, 'legacy_column_shape'):
            d.derive_legacy(fixture(), 'id ack', 'id')

    def test_rejects_unsafe_table_shapes(self):
        for tables in ({}, {'Bad': 'id'}, {'ok': "id'); import os"}, {'x' * 41: 'id'}):
            with self.assertRaisesRegex(ValueError, 'table_shape'):
                d.derive(fixture(), tables)


class ObserverContinuityTests(unittest.TestCase):
    def setUp(self):
        sources = Path(__file__).resolve().parents[1]
        observer = (sources / 'runtime-source/component-repair/executor_observer.py').read_bytes()
        guard = (sources / 'nodered-admin-candidate/native_guard.py').read_bytes()
        self.review = dict(reviewed_observer=sha(observer), approved_revision='a' * 64,
                           historical_link='b' * 64, terminal_registrations='c' * 64)
        self.before = fixture(guard) | {'observer': observer}
        policy = json.loads(self.before['admin_policy'])
        policy['native_guard_producer']['existing_executor_source_sha256'] = {'executor_observer.py': sha(observer)}
        self.before['admin_policy'] = json.dumps(policy).encode()
        self.before['admin_unit'] = b'[Service]\nEnvironment=POLICY_SHA256=' + sha(self.before['admin_policy']).encode() + b'\n'

    def test_pins_private_inputs_and_keeps_other_authority(self):
        after = derive_observer_continuity(self.before, **self.review)
        policy = json.loads(after['admin_policy'])
        self.assertIn(b'executor_observer_zigbee.py', after['guard'])
        self.assertIn(b"row['id'] in verified", after['observer'])
        for key in ('approved_revision', 'historical_link', 'terminal_registrations'):
            self.assertEqual(after['observer'].count(self.review[key].encode()), 1)
        self.assertEqual(policy['sources'], {'native_guard.py': sha(after['guard']), 'engine.py': 'e' * 64})
        self.assertEqual(policy['grants'], ['x'])
        self.assertEqual(policy['native_guard_producer']['existing_executor_source_sha256'],
                         {'executor_observer.py': sha(after['observer'])})
        self.assertIn(sha(after['admin_policy']).encode(), after['admin_unit'])

    def test_refuses_unreviewed_observer_and_stale_guard_pins(self):
        with self.assertRaisesRegex(ValueError, 'reviewed_observer_changed'):
            derive_observer_continuity(self.before | {'observer': self.before['observer'] + b'\n'}, **self.review)
        with self.assertRaisesRegex(ValueError, 'policy_source_drift'):
            derive_observer_continuity(self.before | {'guard': self.before['guard'] + b'\n'}, **self.review)


if __name__ == '__main__':
    unittest.main()
