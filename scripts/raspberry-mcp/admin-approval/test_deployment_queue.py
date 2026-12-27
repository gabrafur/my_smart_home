"""Synthetic host ledger tests; no device, credential or live state."""
import contextlib
import fcntl
import json
from pathlib import Path
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
import unittest

from deployment_queue import Queue, digest

POLICY = {'booking_seconds': 120, 'preferred': []}
TASK = ['a' * 32, 'b' * 32, 'c' * 32]
KEY = ['d' * 64, 'e' * 64, 'f' * 64]
PROFILE = '1' * 64
BASELINE = '2' * 64
INTENT = '3' * 64
SCOPE = '9' * 64
OPERATION = '2' * 32


class QueueTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.policy = POLICY
        self.now = 10_000
        self.observed = {}

    @contextlib.contextmanager
    def queue(self):
        with (self.folder/'canonical.lock').open('a') as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            with Queue(self.folder/'database', self.policy,
                       lambda job, now: self.observed.get(job['id']), lambda: self.now) as queue:
                queue.refresh()
                yield queue

    def enqueue(self, index, resources=None):
        with self.queue() as queue:
            return queue.enqueue('admin' if resources else 'nodered', TASK[index], KEY[index], INTENT,
                                 resources or ['nodered'])

    def test_concurrent_clients_share_queue_and_never_overtake(self):
        with ThreadPoolExecutor(max_workers=2) as workers:
            results = list(workers.map(self.enqueue, (0, 1)))
        self.assertEqual(sorted(job['position'] for job in results), [1, 2])
        extra = self.enqueue(2)
        self.assertEqual(extra['position'], 3)
        with self.queue() as queue:
            for index, result in enumerate(results):
                job = queue.authenticated(result['id'], KEY[index])
                queue.claim(job)
                self.assertEqual(job['state'], 'claimed' if result['position'] == 1 else 'waiting')

    def test_same_task_and_intent_resumes_with_same_id_and_auth_isolated(self):
        first = self.enqueue(0)
        self.assertEqual(first, self.enqueue(0))
        with self.queue() as queue:
            with self.assertRaisesRegex(ValueError, 'queue_credentials_invalid'):
                queue.enqueue('nodered', TASK[0], KEY[1], INTENT, ['nodered'])
            with self.assertRaisesRegex(ValueError, 'queue_intent_changed'):
                queue.enqueue('nodered', TASK[0], KEY[0], PROFILE, ['nodered'])
            queue.cancel(queue.authenticated(first['id'], KEY[0]))
        replay = self.enqueue(0)
        self.assertEqual((replay['id'], replay['state']), (first['id'], 'cancelled'))

    def test_order_is_preallocated_and_disconnected_prebooking_expires(self):
        self.policy = {'booking_seconds': 120, 'preferred': [
            {'task': TASK[0], 'key_sha256': digest(KEY[0])}, {'task': TASK[1], 'key_sha256': digest(KEY[1])},
        ]}
        ordinary = self.enqueue(2)
        self.assertEqual(ordinary['position'], 3)
        with self.queue() as queue:
            with self.assertRaisesRegex(ValueError, 'queue_credentials_invalid'):
                queue.enqueue('nodered', TASK[0], KEY[2], INTENT, ['nodered'])
        second = self.enqueue(1)
        self.assertEqual(second['position'], 2)
        self.now += 121
        with self.queue() as queue:
            self.assertEqual(queue.public(queue.authenticated(second['id'], KEY[1]))['position'], 1)
            self.assertEqual(queue.public(queue.authenticated(ordinary['id'], KEY[2]))['position'], 2)

    def test_distinct_targets_run_and_overlap_with_same_target_waits(self):
        a = 'target:' + '4' * 64
        b = 'target:' + '5' * 64
        first = self.enqueue(0, [a])
        second = self.enqueue(1, [b])
        overlapping = self.enqueue(2, [a, b])
        self.assertEqual((first['position'], second['position'], overlapping['position']), (1, 1, 3))

    def test_rebase_and_real_renewal_do_not_advance_position(self):
        first, other = self.enqueue(0), self.enqueue(1)
        with self.queue() as queue:
            job = queue.authenticated(first['id'], KEY[0])
            queue.claim(job)
            previous = job['expires']
            self.now += 100
            queue.progress(job, PROFILE, BASELINE, SCOPE)
            self.assertEqual(job['expires'], previous)
            self.assertEqual(queue.public(queue.authenticated(other['id'], KEY[1]))['position'], 2)
            queue.selected(job, PROFILE)
            extended = job['expires']
            self.assertGreater(extended, previous)
            self.now += 100
            queue.selected(job, PROFILE)
            self.assertEqual(job['expires'], extended)
            queue.progress(job, '6' * 64, '7' * 64, SCOPE)
            self.assertEqual(queue.public(job)['position'], 1)
            self.assertEqual(queue.public(job)['id'], first['id'])

    def test_progress_idempotent_delegation_and_explicit_scope_rebase(self):
        entry = self.enqueue(0)
        request = {'op': 'progress', 'id': entry['id'], 'key': KEY[0],
                   'profile_sha256': PROFILE, 'baseline_sha256': BASELINE,
                   'scope_sha256': SCOPE, 'operation_id': OPERATION, 'delegate_pc': True}
        with self.queue() as queue:
            job = queue.authenticated(entry['id'], KEY[0])
            queue.claim(job)
            earlier = queue.command(request, 'nodered', None, ['nodered'])
            again = queue.command(request, 'nodered', None, ['nodered'])
            self.assertEqual(earlier['delegation_id'], again['delegation_id'])
            self.assertNotIn('delegation_id', queue.public(queue.authenticated(entry['id'], KEY[0])))
            with self.assertRaisesRegex(ValueError, 'queue_scope_rebase_required'):
                queue.command(dict(request, scope_sha256='a'*64), 'nodered', None, ['nodered'])
            with self.assertRaisesRegex(ValueError, 'queue_qualification_new_operation_required'):
                queue.command(dict(request, scope_sha256='a'*64, prior_scope_sha256=SCOPE),
                              'nodered', None, ['nodered'])
            later = queue.command(dict(request, scope_sha256='a'*64, prior_scope_sha256=SCOPE,
                                       operation_id='3'*32), 'nodered', None, ['nodered'])
            self.assertNotEqual(later['delegation_id'], earlier['delegation_id'])
            self.assertEqual((earlier['id'], earlier['position']), (later['id'], later['position']))

    def test_failure_after_attempt_never_expires_without_reconciliation(self):
        first = self.enqueue(0)
        next_job = self.enqueue(1)
        with self.queue() as queue:
            job = queue.authenticated(first['id'], KEY[0])
            queue.update(job, 'round', 'round_began')
        self.observed[first['id']] = ('reconcile', 'ambiguous_attempt')
        self.now += 3600
        with self.queue() as queue:
            waiting = queue.public(queue.authenticated(next_job['id'], KEY[1]))
            self.assertEqual(waiting['next_event'], 'reconcile_the_exact_attempt')
            self.assertNotIn('retry_after', waiting)
        self.observed[first['id']] = ('reconciled', 'verified_recovery')
        with self.queue() as queue:
            self.assertEqual(queue.public(queue.authenticated(next_job['id'], KEY[1]))['position'], 1)

    def test_lost_response_and_legacy_refusal_receipts_survive_reopen(self):
        first = self.enqueue(0)
        with self.queue() as queue:
            job = queue.authenticated(first['id'], KEY[0])
            queue.cancel(job)
            legacy = queue.legacy('admin', INTENT, ['nodered'])
            queue.update(legacy, 'cancelled', 'legacy_refused_before_owner_notice')
            queue.refuse(legacy, 'stale_precheck', 'not_started')
        with self.queue() as queue:
            response = queue.command({'op': 'status', 'id': legacy['id']}, 'admin', INTENT, ['nodered'])
            self.assertEqual((response['state'], response['receipt']['effect']), ('cancelled', 'not_started'))
            self.assertIsNone(response['position'])
        self.assertEqual(self.enqueue(1)['position'], 1)

    def test_observer_failure_blocks_only_its_resource(self):
        one, two = 'target:' + '4' * 64, 'target:' + '5' * 64
        first = self.enqueue(0, [one])
        with self.queue() as queue:
            job = queue.authenticated(first['id'], KEY[0])
            queue.update(job, 'admin', 'attempt_started')
            def broken(row, now):
                raise RuntimeError('unavailable receipt observer')
            queue.observe = broken
            queue.refresh()
            self.assertEqual(queue.public(queue.authenticated(first['id'], KEY[0]))['state'], 'reconcile')
            next_job = queue.enqueue('admin', TASK[1], KEY[1], INTENT, [two])
            self.assertEqual(next_job['position'], 1)

    def test_fresh_legacy_call_after_safe_expiry_joins_at_tail_and_keeps_old_receipt(self):
        with self.queue() as queue:
            prior = queue.legacy('admin', INTENT, ['nodered'])
        second = self.enqueue(1)
        self.now += 301
        with self.queue() as queue:
            retried = queue.legacy('admin', INTENT, ['nodered'], retry_without_effect=True)
            self.assertNotEqual(prior['id'], retried['id'])
            self.assertEqual(queue.public(retried)['position'], 2)
            old = queue.command({'op': 'status', 'id': prior['id']}, 'admin', INTENT, ['nodered'])
            self.assertEqual((old['state'], old['receipt']['effect']), ('expired', 'not_started'))
            self.assertEqual(queue.public(queue.authenticated(second['id'], KEY[1]))['position'], 1)

    def test_expired_verified_selection_keeps_effect_and_allows_legacy_tail_retry(self):
        with self.queue() as queue:
            old = queue.legacy('nodered', PROFILE, ['nodered'])
            queue.claim(old)
            queue.selected(old, PROFILE)
        other = self.enqueue(1)
        self.now += 901
        with self.queue() as queue:
            receipt = queue.public(queue.lookup('id', old['id']))
            self.assertEqual((receipt['state'], receipt['receipt']['effect']),
                             ('reconciled', 'selection_verified_without_round'))
            fresh = queue.legacy('nodered', PROFILE, ['nodered'], retry_without_effect=True)
            self.assertNotEqual(fresh['id'], old['id'])
            self.assertEqual(queue.public(fresh)['position'], 2)
            self.assertEqual(queue.public(queue.authenticated(other['id'], KEY[1]))['position'], 1)

    def test_admin_rebase_keeps_reservation_and_requires_same_resources(self):
        resources = ['target:' + '4' * 64]
        row = self.enqueue(0, resources)
        command = {'op': 'rebase', 'id': row['id'], 'key': KEY[0]}
        another = '8' * 64
        with self.queue() as queue:
            result = queue.command(command, 'admin', another, resources)
            self.assertEqual((result['id'], result['position']), (row['id'], 1))
            self.assertEqual(queue.authenticated(row['id'], KEY[0])['intent'], another)
            with self.assertRaisesRegex(ValueError, 'queue_scope_changed'):
                queue.command(command, 'admin', another, ['nodered'])


if __name__ == '__main__':
    unittest.main()
