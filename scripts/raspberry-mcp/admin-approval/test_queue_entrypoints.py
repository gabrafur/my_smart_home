"""Synthetic integration at the real candidate's authority entry points."""
import ast
import base64
import contextlib
import hashlib
import hmac
import secrets
import stat
import time
import re
import json
import os
from pathlib import Path
import sqlite3
import sys
from types import SimpleNamespace
import unittest

import test_deployment_queue as fixtures
from test_deployment_queue import BASELINE, INTENT, KEY, PROFILE, SCOPE, OPERATION

ADMIN = Path(__file__).resolve().parent
SOURCES = {'admin_approval.py': ADMIN / 'admin_approval.py',
           'raspberry-nodered-dossier': ADMIN.parent / 'nodered-dossier/raspberry-nodered-dossier'}


def namespace(filename, functions, context):
    path = SOURCES[filename]
    tree = ast.parse(path.read_bytes())
    definitions = [node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.ClassDef))
                   and node.name in functions]
    result = dict(context)
    exec(compile(ast.Module(body=definitions, type_ignores=[]), str(path), 'exec'), result)
    return result


class EntryPoints(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.QueueTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.store = self.fixture.folder / 'review'
        self.link = self.store / 'link'
        self.link.mkdir(parents=True)
        self.author = {'author_thread': 'author-fixture', 'author_turn': 'turn-fixture'}
        self.pointer = '7' * 64
        self.selected = []
        self.manifest = {**self.author, 'before_sha256': BASELINE, 'scope_sha256': SCOPE}
        self.receiver = SimpleNamespace(STORE=self.store, LINK=str(self.link),
            read=lambda path: {'profile': self.pointer}, present_or_fail=lambda path: path.exists(),
            r=SimpleNamespace(STATE=self.store, protected=lambda p: None), checkid=lambda v, n: self.need(len(v) == n,'id'))
        self.admin = namespace('admin_approval.py', ('reserve_nodered_round', 'check_nodered_round', 'reserve_nodered_export', 'export_nodered_delegation', 'QueueBlocked'),
                               dict(need=self.need, valid_id=lambda v, p=None: p.fullmatch(v) is not None if p else len(v)==32,
                                    SHA=__import__('re').compile(r'[a-f0-9]{64}'), sha=lambda b: hashlib.sha256(b).hexdigest(),
                                    raw=lambda value: json.dumps(value).encode(), hmac=hmac, secrets=secrets,
                                    time=SimpleNamespace(time=lambda: self.fixture.now)))
        self.selector = namespace('raspberry-nodered-dossier', ('queued_selection','idle','DossierBusy'),
                                   dict(need=self.need, select=self.select, epoch=lambda v: v > 0, time=__import__('time'),
                                        re=__import__('re'), Path=Path))
        self.bridge = SimpleNamespace(deployment_queue=lambda **_: self.fixture.queue(), dossier_selection_conflict=lambda: None)

    @staticmethod
    def need(ok, reason):
        if not ok:
            raise ValueError(reason)

    def select(self, _, key, who, packed, conflict, start):
        start(self.manifest, self.pointer)
        self.selected.append(key)
        self.pointer = key
        return {'selected': key}

    def request(self, challenge):
        return {'key': PROFILE, 'record': {'assignedAt': int(self.fixture.now * 1000), 'challenge': challenge}}

    def test_delegated_ready_requires_the_explicit_ticket_proof_and_exact_author(self):
        first = self.fixture.enqueue(0)
        second = self.fixture.enqueue(1)
        with self.fixture.queue() as queue:
            job = queue.authenticated(first['id'], KEY[0])
            queue.claim(job)
            delegation = 'a' * 64
            queue.progress(job, PROFILE, BASELINE, SCOPE, OPERATION, token=delegation)
        select = self.selector['queued_selection']
        with self.assertRaisesRegex(ValueError, 'queue_waiting_for_turn'):
            select(self.bridge, self.receiver, PROFILE, 'Other operator', None, (second['id'], KEY[1]))
        self.assertEqual(self.selected, [])
        result = select(self.bridge, self.receiver, PROFILE, 'Home operator', None, (first['id'], KEY[0]))
        self.assertEqual(result['queue']['state'], 'selected')
        reserve = self.admin['reserve_nodered_round']
        request = self.request('8' * 64)
        with self.fixture.queue() as queue:
            with self.assertRaisesRegex(ValueError, 'queue_waiting_for_turn'):
                reserve(queue, self.manifest, request, None)
            export = self.admin['export_nodered_delegation']
            with self.assertRaisesRegex(ValueError, 'queue_delegation_invalid'):
                export(queue, self.manifest, PROFILE, {'id': first['id'], 'token': 'b'*64})
            grant = export(queue, self.manifest, PROFILE, {'id': first['id'], 'token': delegation})
            again = export(queue, self.manifest, PROFILE, {'id': first['id'], 'token': delegation})
            self.assertEqual(grant, again)
            credentials = {k: grant[k] for k in ('id', 'proof')}
            self.assertEqual(reserve(queue, self.manifest, request, credentials), OPERATION)
            self.admin['check_nodered_round'](queue, PROFILE, '8' * 64)
            self.assertEqual(reserve(queue, self.manifest, request, credentials), OPERATION)
            with self.assertRaisesRegex(ValueError, 'queue_round_binding_changed'):
                reserve(queue, self.manifest, self.request('9' * 64), credentials)
            with self.assertRaisesRegex(ValueError, 'queue_round_not_reserved'):
                self.admin['check_nodered_round'](queue, PROFILE, '9' * 64)
        with self.fixture.queue() as queue:
            self.assertEqual(queue.public(queue.authenticated(second['id'], KEY[1]))['position'], 2)

    def test_legacy_ready_may_use_legacy_turn_without_new_client_protocol(self):
        with self.fixture.queue() as queue:
            self.assertIsNone(self.admin['reserve_nodered_round'](
                queue, self.manifest, self.request('8' * 64), None))
            job, = queue.active()
            self.assertEqual(job['state'], 'round')
            self.assertIsNone(job['auth'])
            self.assertTrue(job['authority'].startswith('legacy-nodered:'))

    def test_lost_selection_answer_can_resume_the_exact_selection_and_base(self):
        first = self.fixture.enqueue(0)
        with self.fixture.queue() as queue:
            job = queue.authenticated(first['id'], KEY[0])
            queue.claim(job)
            queue.progress(job, PROFILE, BASELINE, SCOPE, OPERATION)
            queue.update(job, 'selecting', 'selection_attempt_recorded', recovery='selection', profile=PROFILE,
                         previous_profile=self.pointer,
                         author={'thread': self.author['author_thread'], 'turn': self.author['author_turn']})
        self.pointer = PROFILE
        result = self.selector['queued_selection'](self.bridge, self.receiver, PROFILE, 'Home operator', None,
                                                   (first['id'], KEY[0]))
        self.assertEqual(result['queue']['id'], first['id'])
        self.assertEqual(result['queue']['state'], 'selected')

    def test_pending_bridge_alone_does_not_create_a_managed_reservation(self):
        (self.link/'pending').touch()
        idle = self.selector['idle']
        idle(self.receiver, [], check_bridge_pending=False)
        with self.assertRaisesRegex(ValueError, 'round_pending'):
            idle(self.receiver, [])

    def test_legacy_cli_can_select_without_qualification_fields(self):
        result = self.selector['queued_selection'](self.bridge, self.receiver, PROFILE, 'Home operator', None, None)
        self.assertEqual(result['selected'], PROFILE)
        self.assertEqual(result['queue']['state'], 'selected')

    def test_delegated_unbound_ready_can_expire_with_operation_id(self):
        now = self.fixture.now
        payload = json.dumps({'record': {'challenge': '8'*64, 'assignedAt': now*1000 - 300_100}}).encode()
        record = {'payload': base64.b64encode(payload).decode(), 'digest': hashlib.sha256(payload).hexdigest(),
                  'operation_id': OPERATION}
        (self.store / ('ready-' + '8' * 64)).write_text(json.dumps(record))
        self.receiver.read = lambda p: json.loads(p.read_text())
        self.receiver.sha = lambda b: hashlib.sha256(b).hexdigest()
        self.receiver.r.load = json.loads
        probe = namespace('raspberry-nodered-dossier', ('check_unbound_rounds','DossierBusy'),
                          dict(need=self.need, base64=base64))
        probe['check_unbound_rounds'](self.receiver, now)

    def test_legacy_admin_refusal_leaves_receipt_without_holding_the_turn(self):
        plan = '0' * 32
        admin = namespace('admin_approval.py', ('queued_run', 'reserve_administrative', 'AdministrativeQueueRefused',
                                               'safe_queue_reason'),
            dict(queue_input=lambda: None, load=lambda _: (self.store, {'schema': 1}),
                 check_program_unchanged=lambda _: None,
                 plan_resources=lambda *a: ['nodered'], digest=lambda _: INTENT, raw=lambda v: json.dumps(v).encode(),
                 time=SimpleNamespace(time=lambda: self.fixture.now), re=__import__('re'), need=self.need, os=os,
                 requests=lambda _: [], outcome=lambda _: None, declined=lambda _: False, exclusive=lambda _: contextlib.nullcontext(),
                 controller_successor=lambda _: False,
                 deployment_queue=self.fixture.queue,
                 run=lambda _: self.need(False, 'precheck_failed')))
        with self.assertRaisesRegex(ValueError, 'precheck_failed') as refusal:
            admin['queued_run'](plan)
        with self.fixture.queue() as queue:
            old = queue.lookup('authority', 'legacy-admin:' + INTENT)
            self.assertEqual((old['state'], queue.public(old)['receipt']['effect']), ('cancelled', 'not_started'))
            self.assertEqual(refusal.exception.receipt['id'], old['id'])
            self.assertEqual(refusal.exception.receipt['plan_id'], plan)
        self.assertEqual(self.fixture.enqueue(0)['position'], 1)

    def test_controller_reservation_refresh_blocks_run_and_cancel_on_missing_proof(self):
        plan = '0' * 32
        resources = ['target:' + 'a' * 64]
        with self.fixture.queue() as queue:
            ticket = queue.enqueue('admin', plan, KEY[0], INTENT, resources)
        credentials = {'id': ticket['id'], 'key': KEY[0]}
        self.fixture.observed[ticket['id']] = ('reconcile', 'precheck_closure_unproven')
        admin = namespace('admin_approval.py', ('queued_run', 'reserve_administrative'),
            dict(queue_input=lambda: credentials, load=lambda _: (self.store, {'schema': 3}),
                 check_program_unchanged=lambda _: None, plan_resources=lambda *a: resources,
                 digest=lambda _: INTENT, raw=lambda v: json.dumps(v).encode(),
                 time=SimpleNamespace(time=lambda: self.fixture.now), need=self.need, contextlib=contextlib,
                 exclusive=lambda _: contextlib.nullcontext(), controller_successor=lambda _: True,
                 deployment_queue=self.fixture.queue, run=lambda _: self.fail('reconciliation must block run')))
        result = json.loads(admin['queued_run'](plan, explicit=True))
        self.assertEqual((result['id'], result['state'], result['plan_id']), (ticket['id'], 'reconcile', plan))
        with self.fixture.queue() as queue:
            for command in ('cancel', 'rebase'):
                with self.subTest(command=command), self.assertRaisesRegex(ValueError, 'queue_reconciliation_required'):
                    queue.command({'op': command, **credentials}, 'admin', INTENT, resources)

    def test_selected_pointer_reconciled_is_not_reported_as_never_started(self):
        row = self.fixture.enqueue(0)
        with self.fixture.queue() as queue:
            job = queue.authenticated(row['id'], KEY[0])
            queue.update(job, 'selecting', 'selection_attempt_recorded')
        self.fixture.observed[row['id']] = ('reconciled', 'selection_verified_without_starting_round')
        with self.fixture.queue() as queue:
            result = queue.public(queue.authenticated(row['id'], KEY[0]))
            self.assertEqual((result['state'], result['receipt']['effect']),
                             ('reconciled', 'selection_verified_without_round'))

    def test_admin_completion_never_promotes_decline_rollback_or_expiry(self):
        state = {'value': None}
        admin = namespace('admin_approval.py', ('observe_administrative_queue',),
            dict(load=lambda _: (self.store, {'files': []}), outcome=lambda _:state['value'],
                 exceptional=lambda _: False, controller_successor=lambda _: False,
                 declined=lambda _: state['value'] == 'declined', requests=lambda _: []))
        job = {'plan_id': '0' * 32, 'expires': self.fixture.now, 'resume_state': None}
        for source, expected in (('applied', 'completed'), ('rolled_back', 'reconciled'),
                                 ('declined', 'cancelled'), (None, 'expired')):
            with self.subTest(source=source):
                state['value'] = source
                self.assertEqual(admin['observe_administrative_queue'](job, self.fixture.now)[0], expected)

    def test_public_receipt_preserves_a_legacy_controller_acceptance_without_queue_evidence(self):
        plan = {'files': []}
        attempt = {'operation_id': OPERATION, 'at': self.fixture.now}
        legacy = json.dumps({'result': 'applied', 'attempt': attempt, 'afterimage': True})
        # The 0726 marker and output predate per-run starts, ends and queue hashes.
        (self.store / 'precheck-start').touch()
        (self.store / 'controller-precheck-01234567.log').write_bytes(b'fixture\n')
        admin = namespace('admin_approval.py',
                          ('administrative_receipt', 'controller_needs_reconciliation', 'applied_attempt_agrees'),
                          dict(load=lambda _: (self.store, plan), receipt=lambda _: legacy, json=json,
                               controller_successor=lambda _: True, read_attempt=lambda _: attempt,
                               controller_precheck_jobs=lambda _: [], contextlib=contextlib,
                               sqlite3=sqlite3, raw=lambda value: json.dumps(value).encode(),
                               PRECHECK_RECORD=re.compile(r'precheck-[0-9a-f]{32}-(start|end)\.json')))
        ident = '0' * 32
        self.assertEqual(admin['administrative_receipt'](ident), legacy)
        (self.store / f"precheck-{'1' * 32}-start.json").touch()
        self.assertEqual(json.loads(admin['administrative_receipt'](ident)),
                         {**json.loads(legacy), 'result': 'reconcile'})

    def test_queue_releases_the_next_turn_only_after_a_pre_attempt_expiry_is_proved(self):
        ident = '0' * 32
        resources = ['target:' + 'a' * 64]
        reason = 'administrative_precheck_closed_without_effect'
        plan = {'files': []}

        def missing_attempt(_):
            raise FileNotFoundError('attempt.json')

        def observe_precheck(job, base, sealed, now):
            self.assertEqual((base, sealed, now), (self.store, plan, self.fixture.now))
            self.assertEqual(job['controller_attempt_sha256'], INTENT)
            self.assertEqual(job['controller_attempt_expiry'], proof)
            job['precheck_closure_sha256'] = SCOPE
            return 'expired', reason

        admin = namespace('admin_approval.py', ('observe_administrative_queue', 'reservation_attempt_matches'),
                          dict(need=self.need, digest=fixtures.digest,
                               load=lambda _: (self.store, plan), read_attempt=missing_attempt,
                               observe_controller_precheck=observe_precheck))
        with self.fixture.queue() as queue:
            first = queue.enqueue('admin', ident, KEY[0], INTENT, resources)
            second = queue.enqueue('admin', '1' * 32, KEY[1], INTENT, resources)
            first = queue.lookup('id', first['id'])
            queue.claim(first)
            queue.update(first, 'admin', 'administrative_attempt_reserved', plan_id=ident,
                         controller_attempt_sha256=INTENT)
            queue.observe = admin['observe_administrative_queue']
            queue.refresh()
            held = queue.lookup('id', first['id'])
            following = queue.lookup('id', second['id'])
            self.assertEqual((held['state'], held['events'][-1]['reason']),
                             ('reconcile', 'administrative_attempt_unresolved'))
            self.assertEqual((following['state'], queue.public(following)['position']), ('waiting', 2))

            proof = {'attempt': {'operation_id': OPERATION}, 'at': self.fixture.now}
            with queue.change():
                held['controller_attempt_expiry'] = proof
                queue.store(held)
            queue.refresh()
            closed = queue.lookup('id', first['id'])
            following = queue.lookup('id', second['id'])
            self.assertEqual((closed['state'], closed['precheck_closure_sha256']), ('expired', SCOPE))
            self.assertEqual((closed['events'][-1]['reason'], closed['events'][-1]['effect']), (reason, 'not_started'))
            self.assertEqual((following['state'], queue.public(following)['position']), ('offered', 1))



if __name__ == '__main__':
    unittest.main()
