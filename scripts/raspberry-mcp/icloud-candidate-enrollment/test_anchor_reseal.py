import contextlib
import hashlib
import json
from pathlib import Path
import sys
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import anchor_reseal as ar  # noqa: E402
import install_review as ir  # noqa: E402
from test_install_review import Fixture  # noqa: E402

WORKER = '/usr/local/lib/raspberry-mcp-events/worker.py'
OTHER = '/usr/local/lib/raspberry-nodered-binding/broker.py'
TASK_CONTROL = ar.TASK + 'task_control.py'


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def policy_scope(p):
    leaves = (WORKER, ar.REPAIR_POLICY)
    scope = {k: v for k, v in p.items() if k != 'dependencies'}
    scope['dependencies'] = {k: v for k, v in p['dependencies'].items() if k not in leaves}
    return sha(ar.ser(scope))


LOADER = {'CLIENT_LEAVES': (WORKER, ar.REPAIR_POLICY), 'policy_scope': policy_scope}


class FakeRuntime:
    def __init__(self, test):
        self.test, self.reloads, self.fail = test, 0, False

    def operator(self):
        pass

    def lock(self):
        return contextlib.nullcontext()

    def reload(self):
        self.reloads += 1

    def native_validate(self, anchor_body):
        if self.fail:
            raise ValueError('standing_dependency_changed')
        activation = json.loads(self.test.read(ar.ACTIVATION))
        assert activation['enrollment_sha256'] == sha(anchor_body) == sha(self.test.read(ar.ANCHOR))


class AnchorResealTest(Fixture):
    def write(self, name, body):
        p = self.root / name.lstrip('/')
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(body if isinstance(body, bytes) else body.encode())
        return p.read_bytes()

    def read(self, name):
        return (self.root / name.lstrip('/')).read_bytes()

    def setUp(self):
        super().setUp()
        fe = next(f for f in self.files if f['slot'] == 'icloud_frontend')['before_sha256']
        live = self.write(TASK_CONTROL, 'reviewed task control\n')
        other = self.write(OTHER, 'unchanged broker\n')
        worker = self.write(WORKER, 'worker\n')
        # Pretty-printed like the host policies: bytes outside the pins must survive.
        tp = self.write(ar.TASK_POLICY, json.dumps({'enabled': True, 'dependencies': {ar.FRONTEND: fe}}, indent=2))
        rp = self.write(ar.REPAIR_POLICY, json.dumps(
            {'scope': 'repair', 'dependencies': {ar.FRONTEND: fe, ar.TASK_POLICY: sha(tp)}}, indent=2))
        component = {'principal_sha256': 'p' * 64, 'dependencies': {
            ar.TASK_POLICY: sha(tp), ar.REPAIR_POLICY: sha(rp), TASK_CONTROL: sha(live), WORKER: sha(worker)}}
        cp = self.write(ar.COMPONENT_POLICY, json.dumps(component, indent=1))
        v2 = {'enabled': True, 'lease_kind': 'persistent_revocable', 'source_hashes': {'task_control.py': sha(live)}}
        self.write(ar.V2_POLICY, json.dumps(v2))
        old_pin = 'd' * 64
        prior = {**component, 'dependencies': {**component['dependencies'], TASK_CONTROL: old_pin}}
        anchor = {'enabled': True, 'component_id': 'observacao_host', 'capacity': {'active': 1},
                  'dependencies': {ar.TASK_POLICY: sha(tp), TASK_CONTROL: old_pin, ar.REPAIR_POLICY: sha(rp),
                                   WORKER: sha(worker), OTHER: sha(other), '/usr/bin/node': 'n' * 64},
                  'policy_sha256': policy_scope(prior),
                  'native_task_binding': {'schema': 'v', 'policy_scope_sha256': 'e' * 64}}
        an = self.write(ar.ANCHOR, ar.ser(anchor) + b'\n')
        (self.root / ar.CONTINUITY.lstrip('/') / 'operations').mkdir()
        self.write(ar.ACTIVATION, ar.ser({
            'schema': 'component_standing_native_activation_v1', 'enrollment_sha256': sha(an),
            'operation_id': 'a' * 32, 'reviewed_bundle_sha256': 'b' * 64, 'activated_at': 1,
            'native_operator_authenticated': True}) + b'\n')
        reference = {'enrollment_sha256': sha(an), 'provider': 'component'}
        self.write(ar.OWNER_POLICY, json.dumps({'component_standing_provider': reference, 'other': 1}, indent=2))
        self.write(ar.INGRESS, json.dumps({'reference': reference}))
        self.write(ar.INGRESS_ACTIVATION, json.dumps({'reference_sha256': sha(ar.ser(reference)), 'at': 1}))
        self.write(ar.GUARD, 'ExecStart=/usr/bin/python3 bootstrap.py %s guard\n' % sha(cp))
        for unit in (ar.JOB, ar.VALIDATE):
            self.write(unit, 'ExecStart=/usr/bin/python3 -I continuity_entry.py %s job\n' % sha(an))
        for name, value in (('ANCHOR_BEFORE', sha(an)), ('V2_SCOPE_BEFORE', 'e' * 64),
                            ('V2_SCOPE_REVIEWED', ar.native_scope(v2)),
                            ('REVIEWED_DRIFT', {TASK_CONTROL: (old_pin, sha(live))})):
            self.enterContext(mock.patch.object(ar, name, value))
        self.runtime = FakeRuntime(self)
        self.snapshot = self.tree()

    def run_verb(self, *argv, now=1000):
        op = ar.Operator(self.host(), LOADER, self.runtime)
        return ar.main(list(argv), operator=op, now=now)

    def planned(self):
        out = self.run_verb('plan', str(self.request))
        self.assertEqual(out['state'], 'planned', out)
        self.assertEqual(self.tree(), self.snapshot)  # only private state was written
        return out['plan_sha256']

    def test_plan_apply_verify_rollback(self):
        digest = self.planned()
        out = self.run_verb('apply', str(self.request), digest)
        self.assertEqual(out['state'], 'applied', out)
        self.assertEqual(self.run_verb('verify'), {'state': 'verified', 'mismatch': []})
        self.assertEqual(self.runtime.reloads, 1)
        anchor = json.loads(self.read(ar.ANCHOR))
        old = json.loads(self.snapshot[ar.ANCHOR.lstrip('/')])
        self.assertEqual({k for k in old if old[k] != anchor[k]},
                         {'dependencies', 'policy_sha256', 'native_task_binding'})
        moved = {k for k in old['dependencies'] if old['dependencies'][k] != anchor['dependencies'][k]}
        self.assertEqual(moved, {ar.TASK_POLICY, TASK_CONTROL})
        new_anchor = sha(self.read(ar.ANCHOR))
        self.assertEqual(json.loads(self.read(ar.OWNER_POLICY))['component_standing_provider']['enrollment_sha256'],
                         new_anchor)
        self.assertIn(new_anchor.encode(), self.read(ar.JOB))
        self.assertIn(sha(self.read(ar.COMPONENT_POLICY)).encode(), self.read(ar.GUARD))
        self.assertEqual(json.loads(self.read(ar.TASK_POLICY))['dependencies'][ar.FRONTEND],
                         sha(self.read(ar.FRONTEND)))
        self.assertIn(b'\n  "dependencies"', self.read(ar.TASK_POLICY))  # formatting preserved
        self.assertEqual(self.read(ir.CONTRACT), b'{"sealed":true}')
        self.assertEqual(self.run_verb('rollback')['state'], 'rolled_back')
        self.assertEqual(self.tree(), self.snapshot)
        self.assertEqual(self.runtime.reloads, 2)
        self.assertEqual(self.run_verb('apply', str(self.request), digest)['reason'], 'existing_receipt_observe_only')

    def test_unapproved_plan_digest_is_refused(self):
        self.planned()
        self.assertEqual(self.run_verb('apply', str(self.request), '0' * 64)['reason'], 'plan_not_approved')
        self.assertEqual(self.tree(), self.snapshot)

    def test_change_after_approval_is_refused(self):
        digest = self.planned()
        owner = json.loads(self.read(ar.OWNER_POLICY))
        owner['other'] = 2  # unpinned bytes change the derived row, hence the digest
        self.write(ar.OWNER_POLICY, json.dumps(owner, indent=2))
        self.snapshot = self.tree()
        self.assertEqual(self.run_verb('apply', str(self.request), digest)['reason'], 'plan_changed_since_approval')
        self.assertEqual(self.tree(), self.snapshot)

    def test_repinned_policy_changed_after_plan_is_refused(self):
        digest = self.planned()
        policy = json.loads(self.read(ar.REPAIR_POLICY))
        policy['scope'] = 'wider'
        self.write(ar.REPAIR_POLICY, json.dumps(policy, indent=2))
        self.snapshot = self.tree()
        self.assertEqual(self.run_verb('apply', str(self.request), digest)['reason'], 'expected_dependency_pin_changed')
        self.assertEqual(self.tree(), self.snapshot)

    def test_unreviewed_anchor_drift_refuses_plan(self):
        self.write(OTHER, 'unreviewed change\n')
        self.assertEqual(self.run_verb('plan', str(self.request))['reason'], 'unreviewed_anchor_drift')

    def test_reviewed_drift_must_match_both_ends(self):
        self.write(TASK_CONTROL, 'another task control\n')
        self.assertEqual(self.run_verb('plan', str(self.request))['reason'], 'reviewed_drift_changed')

    def test_anchor_other_than_baseline_is_refused(self):
        self.write(ar.ANCHOR, self.read(ar.ANCHOR).replace(b'"enabled":true', b'"enabled":false'))
        self.assertEqual(self.run_verb('plan', str(self.request))['reason'], 'anchor_not_reviewed_baseline')

    def test_scope_change_in_component_policy_is_refused(self):
        policy = json.loads(self.read(ar.COMPONENT_POLICY))
        policy['principal_sha256'] = 'q' * 64
        self.write(ar.COMPONENT_POLICY, json.dumps(policy, indent=1))
        self.assertEqual(self.run_verb('plan', str(self.request))['reason'], 'component_policy_outside_review')

    def test_other_pins_on_package_still_refuse(self):
        jobs = next(f for f in self.files if f['slot'] == 'icloud_daemon')
        policy = json.loads(self.read(ar.COMPONENT_POLICY))
        policy['dependencies'][ir.DESTINATIONS['icloud_daemon']] = jobs['before_sha256']
        self.write(ar.COMPONENT_POLICY, json.dumps(policy, indent=1))
        out = self.run_verb('plan', str(self.request))
        self.assertEqual(out['reason'], 'sealed_dependency_pin_requires_separate_approval')

    def test_failed_native_validation_restores_every_row(self):
        digest = self.planned()
        self.runtime.fail = True
        out = self.run_verb('apply', str(self.request), digest)
        self.assertEqual((out['state'], out['reason'], out['own_rollback']),
                         ('stopped_partial', 'ValueError', 'rolled_back'))
        self.assertEqual(self.tree(), self.snapshot)
        self.assertEqual(self.runtime.reloads, 2)

    def test_foreign_change_blocks_only_that_row(self):
        digest = self.planned()
        self.assertEqual(self.run_verb('apply', str(self.request), digest)['state'], 'applied')
        self.write(ar.OWNER_POLICY, b'{"foreign":true}')
        out = self.run_verb('rollback')
        self.assertEqual(out, {'state': 'rollback_blocked_foreign_change', 'blockers': [ar.OWNER_POLICY]})
        expected = dict(self.snapshot, **{ar.OWNER_POLICY.lstrip('/'): b'{"foreign":true}'})
        self.assertEqual(self.tree(), expected)


if __name__ == '__main__':
    unittest.main()
