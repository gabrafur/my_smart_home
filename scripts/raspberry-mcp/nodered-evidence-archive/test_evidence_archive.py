import fcntl
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import evidence_archive as e

A, B, C, D, E, F = (n * 32 for n in 'abcdef')
OLD = 30 * e.DAY


class Archive(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        os.umask(0o077)
        self.state, self.archive = root / 'state', root / 'archive'
        for name in ('operations', 'sessions', 'attestations/peer', 'recoveries'):
            (self.state / name).mkdir(parents=True)
        self.locks = tuple(root / f'lock{n}' for n in range(2))
        for lock in self.locks:
            lock.touch()
        self.enterContext(patch.multiple(e, STATE=self.state, ARCHIVE=self.archive,
                                         REVIEWS=root / "reviews", LOCKS=self.locks, PAUSE=0))

    def put(self, name, value, age=OLD):
        path = self.state / name
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps(value))
        for item in (path, path.parent):
            os.utime(item, (time.time() - age,) * 2)
        return path

    def session(self, name, lease=None, age=OLD, confirmed=True, receipt=True):
        self.put(f'sessions/{name}.intent.json', {'session_id': name}, age)
        if lease:
            self.put(f'sessions/{name}.token.json', {'request_peer': {'lock_lease_id': lease}}, age)
        if receipt:
            self.put(f'sessions/{name}.receipt.json', {'source': 'own_nodered_admin_session_cleanup',
                                                       'security_cleanup_confirmed': confirmed}, age)

    def active(self, kind):
        return sorted(item.name for item in (self.state / e.PLACES[kind]).iterdir())

    def test_external_proofs_keep_old_plans_after_restore(self):
        for name in (A, B, C):
            self.put(f'operations/{name}/plan.json', {})
        e.archive()
        e.REVIEWS.mkdir()
        (e.REVIEWS / ('inspected-' + '1' * 64)).write_text(json.dumps({'operation': A}))
        self.put(f'attestations/{B}/validation.json', {})
        for name in (A, B, C):
            e.restore('operations', name)
        self.assertEqual(e.archive()['operations']['moved'], 1)
        self.assertEqual(self.active('operations'), [A, B])

    def test_bad_inspection_stops_before_any_move(self):
        self.put(f'operations/{A}/plan.json', {})
        e.REVIEWS.mkdir()
        (e.REVIEWS / ('inspected-' + '2' * 64)).write_text('{}')
        with self.assertRaisesRegex(ValueError, 'invalid_inspection'):
            e.archive()
        self.assertEqual(self.active('operations'), [A])

    def test_only_plans_nobody_acted_on_leave(self):
        self.put(f'operations/{A}/plan.json', {})
        self.put(f'operations/{B}/plan.json', {}, 3600)
        for name in ('plan.json', 'intent.json', 'receipt.json'):
            self.put(f'operations/{C}/{name}', {})
        self.put(f'operations/{D}/plan.json', {})
        self.put(f'operations/{D}/validation.json', {})
        self.assertEqual(e.archive()['operations'], {'moved': 1, 'selected': 0, 'active': 3})
        self.assertEqual(self.active('operations'), [B, C, D])
        self.assertEqual((self.archive / 'operations' / A / 'plan.json').read_text(), '{}')

    def test_settled_sessions_leave_with_their_proofs(self):
        self.session(A, lease=D)
        self.session(B, lease=E, confirmed=False)
        self.session(C, lease=F, age=3600)
        for name in (A, B, C):
            self.put(f'session-cleanup-evidence/{name}.json', {'session_id': name, 'lock_lease_id': D})
        for lease in (D, E, F):
            self.put(f'attestations/peer/{lease}/{A}.json', {})
        e.archive()
        self.assertEqual({n.split('.')[0] for n in self.active('sessions')}, {B, C})
        self.assertEqual(self.active('peer'), [E, F])
        self.assertEqual(len(list((self.archive / 'sessions').iterdir())), 3)

    def test_cited_or_recent_records_stay(self):
        for name in (A, B, C, D):
            self.put(f'attestations/peer/{name}/{E}.json', {})
        self.put(f'attestations/peer/{D}/{E}.json', {}, 3600)
        self.put('recoveries/00.json', {'lock_lease_id': A})
        self.put(f'operations/{F}/plan.json', {}, 3600)
        self.put('large.json', {'lock_lease_id': B, 'flows': 'x' * (2 << 20)})
        self.session(E)
        self.put('block.json', {'session_id': E})
        e.archive()
        self.assertEqual(self.active('peer'), [A, B, D])
        self.assertEqual(len(self.active('sessions')), 2)

    def test_interruption_never_leaves_an_intent_without_receipt(self):
        self.session(A, lease=D)
        real, calls = e.move, []

        def stop(source, target):
            if len(calls) == 1:
                raise KeyboardInterrupt
            calls.append(source.name)
            real(source, target)
        with patch.object(e, 'move', stop), self.assertRaises(KeyboardInterrupt):
            e.archive()
        self.assertEqual(calls, [f'{A}.intent.json'])
        e.archive()
        self.assertEqual(self.active('sessions'), [])
        moved = []
        with patch.object(e, 'move', lambda s, t: (moved.append(s.name), real(s, t))):
            self.assertEqual(e.restore('sessions', A), {'restored': 3})
        self.assertEqual(moved[-1], f'{A}.intent.json')
        self.assertEqual(len(self.active('sessions')), 3)

    def test_busy_coordinator_and_unexpected_content_change_nothing(self):
        self.put(f'operations/{A}/plan.json', {})
        with open(self.locks[1]) as other:
            fcntl.flock(other, fcntl.LOCK_EX)
            with self.assertRaisesRegex(ValueError, 'busy'):
                e.archive()
        for bad in (f'sessions/{A}.other.json', 'sessions/x.intent.json', 'operations/x/plan.json'):
            path = self.put(bad, {})
            with self.subTest(bad), self.assertRaises(ValueError):
                e.archive()
            path.unlink()
            if 'operations' in bad:
                path.parent.rmdir()
        self.assertEqual(self.active('operations'), [A])
        e.archive()
        self.put(f'operations/{A}/plan.json', {'again': True})
        e.archive()
        kept = sorted((self.archive / 'operations').iterdir())
        self.assertEqual([(p / 'plan.json').read_text() for p in kept], ['{}', '{"again": true}'])
        self.assertEqual(kept[0].name, A)

    def test_work_is_split_into_short_turns(self):
        for number in range(6):
            self.put(f'operations/{number:032x}/plan.json', {})
        turns = []
        real = e.turn
        with patch.object(e, 'TURN', 0), patch.object(e, 'turn', lambda: turns.append(1) or real()):
            self.assertEqual(e.archive()['operations'], {'moved': 0, 'selected': 6, 'active': 6})
        self.assertEqual(len(turns), e.TURNS)
        self.assertEqual(e.archive()['operations'], {'moved': 6, 'selected': 0, 'active': 0})

    def test_a_busy_turn_does_not_end_the_run(self):
        self.put(f'operations/{A}/plan.json', {})
        real, calls = e.turn, []

        def contended():
            calls.append(1)
            e.need(len(calls) > 2, 'busy')
            return real()
        with patch.object(e, 'turn', contended):
            self.assertEqual(e.archive()['operations'], {'moved': 1, 'selected': 0, 'active': 0})

    def test_check_moves_nothing(self):
        self.put(f'operations/{A}/plan.json', {})
        with patch.object(e.os, 'geteuid', lambda: 0), patch.object(e, 'private', lambda p, folder=False: p.lstat()):
            self.assertEqual(e.main(['check'])['operations'], {'selected': 1, 'active': 1})
        self.assertFalse(self.archive.exists())


if __name__ == '__main__':
    unittest.main()
