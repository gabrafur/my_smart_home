"""Isolated tests. No root, network, device, house file or real approval."""
import asyncio
import contextlib
import json
import os
import re
import shutil
import signal
import subprocess
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'nodered-admin-candidate'))
import admin_approval as a  # noqa: E402
import owner_mobile as mobile  # noqa: E402

OWNER = 'a' * 32
EXECUTE = a.execute
ME = [os.getuid(), os.getgid()]


class Approval(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.house, self.package = root / 'house', root / 'package'
        for folder in ('house/scripts', 'house/homeassistant/dashboards', 'house/docs', 'proc', 'package/source', 'state', 'requests', 'owner'):
            (root / folder).mkdir(parents=True, mode=0o700)
        self.file = self.house / 'scripts/tool.sh'
        self.file.write_text('old\n')
        self.file.chmod(0o755)
        (self.house / '.daily-maintenance.lock').touch()
        self.dossier_fixture = root / 'dossier'
        self.dossier_fixture.write_text('def check_administrative_rounds(*, authenticated_rounds_only): pass\n')
        self.answer, self.sent, self.ran, self.codes, self.hooks, self.root = 'approved', [], [], {}, {}, root
        pins = {'ha': a.sha(OWNER.encode()), 'terminal': 'b' * 64}
        for item in (patch.multiple(a, STATE=root / 'state', REQUESTS=root / 'requests', HOUSE=self.house,
                                    HOUSE_LOCK=self.house / '.daily-maintenance.lock', ROOTS=(self.house,),
                                    PROC=root / 'proc', systemd=self.systemd, responder=lambda: ME[0],
                                    execute=self.execute, NODERED_DOSSIER=self.dossier_fixture,
                                    NODERED_SELECTION_CONTROL=re.compile(
                                        '^' + re.escape(str(self.house)) + a.NODERED_SELECTION_CONTROL.pattern[1:])),
                     patch.multiple(a.c, OWNER_STATE=root / 'owner', owner_identities=lambda: pins,
                                    atomic_create=lambda p, v: a.write_new(p, a.raw(v)), ask_owner=self.push,
                                    checked_read=lambda path, mode: path.read_bytes()),
                     patch.object(mobile, 'STATE', root / 'owner')):
            self.enterContext(item)
        # An answer that never comes must fail the test, not hold it for 15 minutes.
        signal.signal(signal.SIGALRM, signal.default_int_handler)
        signal.alarm(20)

    def tearDown(self):
        signal.alarm(0)

    def execute(self, base, name, path):
        self.ran.append(name)
        self.hooks.get(name, lambda: None)()
        return self.codes.get(name, 0)

    def systemd(self, *args):
        self.ran.append(args[1])
        return subprocess.CompletedProcess(args, 0, b'inactive\n')

    def push(self, request):
        """The real transport logic, with a simulated phone."""
        self.sent.append(request)
        if self.answer is None:
            return
        if self.answer == 'offline':
            raise ConnectionRefusedError
        shown = []

        async def send(message):
            shown.append(message)

        async def receive():
            button = 0 if self.answer == 'approved' else 1
            return {'event_type': mobile.EVENT, 'origin': 'REMOTE', 'context': {'user_id': OWNER},
                    'data': {'action': shown[-1]['data']['actions'][button]['action']}}
        events = []
        decision = asyncio.run(mobile.decide(request, OWNER, 'pt-BR', send, receive, events=events))
        mobile.record_decision(request, decision, 'ha', OWNER.encode(), events)
        self.shown = shown

    def plan(self, scripts=(), files=None, script_bodies=None, **changes):
        new = b'new\n'
        (self.package / 'source/review.md').write_bytes(b'ok')
        (self.package / 'source/tool.sh').write_bytes(new)
        found = {}
        for name in scripts:
            body = (script_bodies or {}).get(name, (name + '\n').encode())
            (self.package / 'source' / name).write_bytes(body)
            found[name] = {'source': name, 'sha256': a.sha(body)}
        if files is None:
            files = [{'path': str(self.file), 'before': a.live(self.file),
                      'after': [a.sha(new), 0o755, *ME], 'source': 'tool.sh'}]
        value = {'schema': 1, 'domain': 'backup', 'risk': 'high', 'reason': 'test', 'baseline': 'test',
                 'summary': {'pt-BR': 'Troca o script.', 'en': 'Replaces the script.'},
                 'review': {'verdict': 'approved', 'reviewer': 'reviewer', 'source': 'review.md', 'sha256': a.sha(b'ok')},
                 'files': files, 'scripts': found, **changes}
        (self.package / 'plan.json').write_text(json.dumps(value))
        return a.prepare(self.package)

    def gate_fixture(self):
        folder = self.house / 'raspberry-admin-approval'
        folder.mkdir(mode=0o755)
        driver = folder / a.GATE_COPY
        self.enterContext(patch.object(a, 'GATE_DRIVER', driver))
        self.marker = a.STATE / a.GATE_MARKER
        ident = self.plan(domain='access', files=[dict(path=str(driver), before=None,
                          after=[a.sha(b'new\n'), 0o600, 0, 0], source='tool.sh')])
        self.registration = a.STATE / ident
        # Simulate the installed root-owned file and its separate deployment.
        driver.write_bytes(b'new\n')
        driver.chmod(0o600)
        owned = {p.stat().st_ino for p in (folder, driver)}
        original = os.fstat

        def simulated_root(fd):
            info = original(fd)
            if info.st_ino in owned:
                values = list(info)
                values[4:6] = [0, 0]
                return os.stat_result(values)
            return info
        self.enterContext(patch.object(os, 'fstat', simulated_root))
        a.write_new(self.registration / 'attempt.json', a.raw({'operation_id': '1' * 32, 'at': time.time()}))
        a.write_new(self.registration / 'result.json', a.raw({'result': 'applied', 'reason': None, 'at': time.time()}))
        self.hold = dict(action='engage', driver_plan=ident, driver_sha256=a.sha(b'new\n'),
                         baseline_sha256='b' * 64, engagement=None)

    def gate_plan(self, **options):
        fields = dict(self.hold, **options)
        ident = self.plan(files=[], gate_hold=fields, schema=2, domain='access',
                          summary=a.GATE_NOTICE[fields['action']])
        base, plan = a.load(ident)
        self.receipt = dict(plan_sha256=a.digest(plan), active=fields['action'] == 'engage',
                            both_off=True, drained=True, verified=True)
        self.hooks['gate'] = lambda: a.write_new(base / 'gate-result.json', a.raw(self.receipt))
        return ident

    def test_gate_two_distinct_high_risk_decisions(self):
        self.gate_fixture()
        start = self.gate_plan()
        ref = self.receipt['plan_sha256']
        self.assertFalse(self.sent or self.ran or self.marker.exists())
        self.assertEqual(a.run(start), 'applied')
        self.assertEqual(len(self.shown), 1)
        self.assertEqual(a.read_json(self.marker)['engagement'], ref)
        for ident in (start, self.registration.name):
            with self.assertRaises(ValueError):
                a.rollback(ident)
        with self.assertRaisesRegex(ValueError, 'gate_hold_active'):
            a.run(self.gate_plan(baseline_sha256='c' * 64))
        with self.assertRaisesRegex(ValueError, 'gate_hold_mismatch'):
            a.run(self.gate_plan(action='release', engagement='d' * 64))
        end = self.gate_plan(action='release', engagement=ref)
        self.assertEqual(a.run(end), 'applied')
        self.assertEqual(len(self.shown), 1)
        self.assertEqual([x['level'] for x in self.sent], ['high', 'high'])
        self.assertEqual([x['confirmation'] for x in self.sent], ['single_v1', 'single_v1'])
        self.assertNotEqual(self.sent[0]['operation_id'], self.sent[1]['operation_id'])
        self.assertEqual(self.ran, ['gate', 'is-active', 'gate'])
        self.assertFalse(self.marker.exists())
        self.assertEqual(a.run(self.gate_plan(baseline_sha256='c' * 64)), 'applied')
        with self.assertRaisesRegex(ValueError, 'gate_hold_mismatch'):
            a.run(self.gate_plan(action='release', engagement=ref, baseline_sha256='f' * 64))

    def test_gate_schema_has_no_custom_payload(self):
        self.gate_fixture()
        _, plan = a.load(self.gate_plan())
        for changes in [dict(risk='medium'), dict(domain='maintenance'), dict(schema=1),
                        dict(summary=a.GATE_NOTICE['release']), dict(files=[{}]), dict(scripts={'apply': {}}),
                        dict(review=dict(plan['review'], source=a.GATE_COPY))]:
            with self.assertRaises(ValueError):
                a.validate(dict(plan, **changes))
        for changes in [dict(action='pulse'), dict(engagement='c' * 64), dict(path='/tmp'),
                        dict(baseline_sha256='x'), dict(driver_plan='..'), dict(action='release')]:
            with self.assertRaises(ValueError):
                a.validate(dict(plan, gate_hold=dict(self.hold, **changes)))
        self.assertFalse(self.sent or self.ran)

    def test_gate_driver_drift_never_runs(self):
        self.gate_fixture()
        start = self.gate_plan()
        a.GATE_DRIVER.chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'gate_driver_refused'):
            a.ask(start)
        a.GATE_DRIVER.chmod(0o600)
        request = a.ask(start)
        a.GATE_DRIVER.write_bytes(b'other')
        with self.assertRaisesRegex(ValueError, 'gate_driver_refused'):
            a.apply(start, request)
        a.GATE_DRIVER.write_bytes(b'new\n')
        (self.registration / 'result.json').unlink()
        with self.assertRaisesRegex(ValueError, 'gate_driver_refused'):
            a.apply(start, request)
        (a.STATE / start / 'source' / a.GATE_COPY).write_bytes(b'other')
        with self.assertRaisesRegex(ValueError, 'source_changed'):
            a.load(start)
        self.assertFalse(self.ran or self.marker.exists())

    def test_gate_ambiguous_result_keeps_marker(self):
        self.gate_fixture()
        start = self.gate_plan()
        ref = self.receipt['plan_sha256']
        self.hooks.clear()
        self.assertEqual(a.run(start), 'needs_person')
        self.assertTrue(self.marker.exists())
        end = self.gate_plan(action='release', engagement=ref)
        self.receipt['drained'] = 1
        self.assertEqual(a.run(end), 'needs_person')
        self.assertTrue(self.marker.exists())
        with self.assertRaisesRegex(ValueError, 'plan_consumed'):
            a.run(end)
        end = self.gate_plan(action='release', engagement=ref, baseline_sha256='e' * 64)
        with patch.object(a, 'systemd', return_value=subprocess.CompletedProcess([], 0, b'active')):
            self.assertEqual(a.run(end), 'needs_person')
        self.assertTrue(self.marker.exists())
        self.assertEqual(self.ran.count('gate'), 2)

    def test_gate_rechecks_capacity_after_owner_decision(self):
        self.gate_fixture()
        start = self.gate_plan()
        with patch.object(a, 'CHANNEL_DAILY', 3):
            approval = a.ask(start)
            a.ask(self.plan())
            with self.assertRaisesRegex(ValueError, 'gate_release_capacity'):
                a.apply(start, approval)
        self.assertFalse(self.marker.exists() or self.ran or (a.STATE / start / 'attempt.json').exists())

    def test_gate_later_refusal_stops_an_approved_request(self):
        self.gate_fixture()
        start = self.gate_plan()
        approval = a.ask(start)
        self.answer = 'declined'
        self.assertEqual(a.run(self.gate_plan(baseline_sha256='e' * 64)), 'declined')
        with self.assertRaisesRegex(ValueError, 'plan_declined'):
            a.apply(start, approval)
        self.assertFalse(self.marker.exists() or self.ran or (a.STATE / start / 'attempt.json').exists())

    def test_gate_capacity_and_decline(self):
        self.gate_fixture()
        start = self.gate_plan()
        with patch.object(a, 'CHANNEL_DAILY', 2), self.assertRaisesRegex(ValueError, 'gate_release_capacity'):
            a.run(start)
        self.answer = 'declined'
        self.assertEqual(a.run(start), 'declined')
        with self.assertRaisesRegex(ValueError, 'plan_declined'):
            a.run(self.gate_plan(baseline_sha256='d' * 64))
        self.assertFalse(self.marker.exists() or self.ran)
        self.assertEqual(len(self.sent), 1)

    def dossier_plan(self):
        target = self.house / 'usr/local/lib/raspberry-nodered-review' / 'v2' / 'review.py'
        target.parent.mkdir(parents=True, exist_ok=True)
        return self.plan(domain='access', files=[dict(path=str(target), before=a.live(target),
                         after=[a.sha(b'new\n'), 0o644, *ME], source='tool.sh')])

    def dossier_conflict(self):
        with a.exclusive(time.time()):
            return a.dossier_selection_conflict()

    def test_dossier_selection_waits_for_a_relevant_pending_or_approved_decision(self):
        plan = self.dossier_plan()
        self.answer = None
        request = a.ask(plan)
        self.assertEqual(self.dossier_conflict()['reason'], 'dossier_selection_decision_open')
        self.answer = 'approved'
        self.push(request)
        self.assertEqual(self.dossier_conflict()['reason'], 'dossier_selection_decision_open')
        self.assertEqual(a.apply(plan, request), 'applied')
        self.assertIsNone(self.dossier_conflict())

    def test_dossier_selection_ignores_unrelated_open_plans(self):
        self.answer = None
        doc = self.house / 'docs/raspberry-nodered-review.md'
        plan = self.plan(('precheck',),
                         script_bodies={'precheck': b'# Explain raspberry-nodered-dossier in this guide.\n'},
                         files=[dict(path=str(doc), before=None,
                                     after=[a.sha(b'new\n'), 0o644, *ME], source='tool.sh')])
        a.ask(plan)
        self.assertIsNone(self.dossier_conflict())

    def test_dossier_selection_checks_expired_and_refused_plans(self):
        plan = self.dossier_plan()
        self.answer = 'declined'
        a.ask(plan)
        self.assertIsNone(self.dossier_conflict())
        other = self.plan(('precheck',), script_bodies={
            'precheck': b'/usr/local/sbin/raspberry-nodered-dossier status\n'})
        self.answer = 'approved'
        request = a.ask(other)
        self.assertEqual(self.dossier_conflict()['reason'], 'dossier_selection_decision_open')
        with patch.object(a.time, 'time', return_value=request['expires_at']):
            self.assertIsNone(self.dossier_conflict())

    def test_round_first_stops_admin_before_the_owner_notice(self):
        self.dossier_fixture.write_text(
            'class DossierBusy(ValueError): pass\n'
            'def check_administrative_rounds(*, authenticated_rounds_only):\n'
            '    blocked = DossierBusy("dossier_round_reserved")\n'
            '    blocked.details = {"retry_after": 42, "next_event": "reservation_expired"}\n'
            '    raise blocked\n')
        plan = self.dossier_plan()
        with self.assertRaisesRegex(ValueError, 'dossier_round_reserved retry_after=42'):
            a.ask(plan)
        self.assertEqual(self.sent, [])
        self.assertEqual(a.requests(a.STATE / plan), [])
        self.assertEqual(a.status(plan), 'prepared')
        self.assertEqual(a.ask(self.plan())['level'], 'high')

    def test_dossier_selection_refuses_to_race_the_existing_channel_lock(self):
        with a.exclusive(time.time()):
            with self.assertRaisesRegex(ValueError, 'channel_busy'):
                self.assertIsNone(self.dossier_conflict())

    def test_partial_attempt_reserves_until_official_rollback(self):
        target = self.house / 'usr/local/lib/raspberry-nodered-review/v2/review.py'
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b'prior')
        plan = self.plan(domain='access', files=[
            dict(path=str(target), before=a.live(target), after=[a.sha(b'new\n'), 0o644, *ME], source='tool.sh'),
            dict(path=str(self.file), before=a.live(self.file), after=[a.sha(b'new\n'), 0o755, *ME], source='tool.sh'),
        ])
        real_place = a.place
        def interrupt_second(path, *args):
            if path == self.file:
                raise KeyboardInterrupt
            return real_place(path, *args)
        with patch.object(a, 'place', interrupt_second), self.assertRaises(KeyboardInterrupt):
            a.run(plan)
        self.assertEqual(a.status(plan), 'uncertain')
        self.assertEqual(target.read_bytes(), b'new\n')
        with patch.object(a.time, 'time', return_value=self.sent[0]['expires_at'] + 1):
            self.assertEqual(self.dossier_conflict(), {
                'reason': 'dossier_selection_recovery_pending', 'plan_id': plan,
                'state': 'uncertain', 'next_event': 'administrative_status_and_rollback',
            })
        with patch.object(a, 'place', side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            a.rollback(plan)
        self.assertEqual(self.dossier_conflict()['state'], 'uncertain')
        with patch.object(a, 'check_dossier_rounds', side_effect=AssertionError('recovery must remain available')):
            self.assertEqual(a.rollback(plan), 'rolled_back')
        self.assertIsNone(self.dossier_conflict())
        self.assertEqual(target.read_bytes(), b'prior')

    def test_failed_recovery_reserves_without_an_expiry(self):
        plan = self.dossier_plan()
        request = a.ask(plan)
        base = a.STATE / plan
        a.write_new(base / 'attempt.json', a.raw({'operation_id': request['operation_id'], 'at': time.time()}))
        a.write_new(base / 'result.json', a.raw({'result': 'needs_person', 'reason': 'fixture', 'at': time.time()}))
        result = self.dossier_conflict()
        self.assertEqual((result['plan_id'], result['state']), (plan, 'needs_person'))
        self.assertNotIn('retry_after', result)

    def test_run_and_applied_rollback_check_the_round_before_house_lock(self):
        plan = self.dossier_plan()
        request = a.ask(plan)
        calls = []
        house = a.house_lock
        @contextlib.contextmanager
        def record_house(deadline):
            calls.append('house')
            with house(deadline):
                yield
        def check(*_):
            self.assertIn(calls, ([], ['round', 'house']))
            calls.append('round')
        with patch.object(a, 'house_lock', record_house), patch.object(a, 'check_dossier_rounds', check):
            self.assertEqual(a.run(plan), 'applied')
            self.assertEqual(a.rollback(plan), 'rolled_back')
        self.assertEqual(calls, ['round', 'house', 'round', 'house'])
        self.assertEqual([r['operation_id'] for r in self.sent], [request['operation_id']])

    def test_two_runs_reuse_one_approved_request_and_apply_once(self):
        plan = self.plan()
        waiting = []
        def interleave(request):
            waiting.append(request['operation_id'])
            if len(waiting) == 1:
                self.assertEqual(a.run(plan), 'applied')
            return 'approved'
        with patch.object(a, 'wait', interleave), self.assertRaisesRegex(ValueError, 'plan_consumed'):
            a.run(plan)
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(waiting, [self.sent[0]['operation_id']] * 2)
        self.assertEqual(a.status(plan), 'applied')

    def test_approved_request_is_reused_with_seconds_left(self):
        plan = self.plan()
        request = a.ask(plan)
        with patch.object(a.time, 'time', return_value=request['expires_at'] - 1):
            self.assertEqual(a.ask(plan), request)
            self.assertEqual(a.run(plan), 'expired')
        self.assertEqual(self.sent, [request])

    def interrupt_request_registration(self, plan):
        with patch.object(a.c, 'atomic_create', side_effect=OSError('interrupted')):
            with self.assertRaises(OSError):
                a.ask(plan)
        saved, = a.requests(a.STATE / plan)
        return saved

    def test_interrupted_registration_repairs_one_envelope_without_sending(self):
        plan = self.plan(('precheck',))
        saved = self.interrupt_request_registration(plan)
        self.assertEqual(self.sent, [])
        self.assertIn('registration_pending_until_', a.status(plan))
        with patch.object(a, 'check_dossier_rounds', wraps=a.check_dossier_rounds) as check_rounds:
            self.assertEqual(a.ask(plan), saved)
        check_rounds.assert_called_once()
        self.assertEqual(self.ran, ['precheck', 'precheck'])
        envelope = a.read_json(a.REQUESTS / (saved['operation_id'] + '.json'))
        self.assertEqual(envelope, {'uid': ME[0], 'request': saved})
        with patch.object(a, 'check_request_preconditions', side_effect=AssertionError('envelope exists')):
            self.assertEqual(a.ask(plan), saved)
        self.assertEqual(len(a.requests(a.STATE / plan)), 1)
        self.assertEqual(self.sent, [])

    def test_recovery_refuses_baseline_drift_before_or_during_precheck(self):
        plan = self.plan(('precheck',))
        saved = self.interrupt_request_registration(plan)
        path = a.REQUESTS / (saved['operation_id'] + '.json')
        self.file.write_text('changed before precheck\n')
        with self.assertRaisesRegex(ValueError, 'baseline_changed'):
            a.ask(plan)
        self.assertFalse(path.exists())
        self.assertEqual(self.ran, ['precheck'])
        self.file.write_text('old\n')
        self.hooks['precheck'] = lambda: self.file.write_text('changed during precheck\n')
        with self.assertRaisesRegex(ValueError, 'baseline_changed'):
            a.ask(plan)
        self.assertFalse(path.exists())
        self.file.write_text('old\n')
        self.hooks.clear()
        self.assertEqual(a.ask(plan), saved)
        self.assertEqual(a.read_json(path)['request'], saved)
        self.assertEqual(self.sent, [])

    def test_recovery_waits_for_round_and_precheck_conflicts_to_clear(self):
        plan = self.plan(('precheck',))
        saved = self.interrupt_request_registration(plan)
        path = a.REQUESTS / (saved['operation_id'] + '.json')
        with patch.object(a, 'check_dossier_rounds', side_effect=ValueError('round_open')):
            with self.assertRaisesRegex(ValueError, 'round_open'):
                a.ask(plan)
        self.assertFalse(path.exists())
        self.codes['precheck'] = 1
        with self.assertRaisesRegex(ValueError, 'precheck_failed'):
            a.ask(plan)
        self.assertFalse(path.exists())
        self.codes.clear()
        self.assertEqual(a.ask(plan), saved)
        self.assertEqual(a.read_json(path)['request'], saved)
        self.assertEqual(a.requests(a.STATE / plan), [saved])
        self.assertEqual(self.sent, [])

    def test_recovery_does_not_register_a_request_that_expires_during_precheck(self):
        plan = self.plan(('precheck',))
        saved = self.interrupt_request_registration(plan)
        expiry = saved['expires_at']
        with patch.object(a.time, 'time', return_value=expiry - 1) as clock:
            self.hooks['precheck'] = lambda: setattr(clock, 'return_value', expiry)
            self.assertEqual(a.run(plan), 'expired')
        self.assertFalse((a.REQUESTS / (saved['operation_id'] + '.json')).exists())
        self.assertEqual(a.requests(a.STATE / plan), [saved])
        self.assertEqual(self.sent, [])

    def test_recovery_does_not_register_an_already_approved_request(self):
        plan = self.plan(('precheck',))
        saved = self.interrupt_request_registration(plan)
        mobile.record_decision(saved, 'approved', 'ha', OWNER.encode(), ['a' * 64])
        with patch.object(a, 'check_request_preconditions', side_effect=AssertionError('not pending')):
            self.assertEqual(a.ask(plan), saved)
        self.assertFalse((a.REQUESTS / (saved['operation_id'] + '.json')).exists())
        self.assertEqual(self.sent, [])

    def test_exact_plan_is_applied_once_after_one_owner_decision(self):
        plan = self.plan(('check',))
        self.assertEqual(self.file.read_text(), 'old\n')
        self.assertEqual(a.status(plan), 'prepared')
        self.assertEqual(a.run(plan), 'applied')
        self.assertEqual((self.file.read_text(), a.live(self.file)[1]), ('new\n', 0o755))
        self.assertEqual([m['title'].split(':')[0] for m in self.shown], ['Backup'])
        self.assertEqual(self.sent[0]['level'], 'high')
        self.assertEqual(self.sent[0]['confirmation'], 'single_v1')
        self.assertEqual(self.shown[0]['data']['actions'][0]['title'], 'Confirmar efeito')
        self.assertTrue(self.shown[0]['data']['actions'][0]['authenticationRequired'])
        self.assertIn('Troca o script. Alcance: 1 arquivo(s) (scripts/tool.sh); '
                      'executa programa como administrador.', self.shown[0]['message'])
        self.assertEqual(self.ran, ['check'])
        self.assertEqual(a.status(plan), 'applied')
        with self.assertRaisesRegex(ValueError, 'plan_consumed'):
            a.run(plan)
        with self.assertRaisesRegex(ValueError, 'plan_consumed'):
            self.file.write_text('old\n'), a.apply(plan, self.sent[0])

    def test_precheck_failure_never_asks(self):
        ident = self.plan(scripts=('precheck', 'apply', 'check', 'rollback'))
        self.codes['precheck'] = 1
        with self.assertRaisesRegex(ValueError, 'precheck_failed'):
            a.run(ident)
        self.assertEqual((self.sent, self.ran, self.file.read_text()), ([], ['precheck'], 'old\n'))

    def test_transient_precheck_after_approval_does_not_spend_it(self):
        ident = self.plan(scripts=('precheck', 'apply', 'check', 'rollback'))
        seen = []

        def flaky():
            seen.append((a.STATE / ident / 'attempt.json').exists())
            self.codes['precheck'] = 1 if len(seen) in (2, 3) else 0
        self.hooks['precheck'] = flaky
        with patch.object(a, 'PRECHECK_PAUSE', 0):
            self.assertEqual(a.run(ident), 'applied')
        self.assertEqual((seen, len(self.sent)), ([False] * 4, 1))
        self.assertEqual(self.ran, ['precheck'] * 4 + ['apply', 'check'])

    def test_lasting_precheck_failure_keeps_the_approval_for_a_later_run(self):
        ident = self.plan(scripts=('precheck', 'apply', 'check', 'rollback'))
        self.hooks['precheck'] = lambda: self.codes.update(precheck=int(bool(self.sent)))
        with patch.multiple(a, PRECHECK_PAUSE=0, PRECHECK_RETRY=0.05), self.assertRaisesRegex(ValueError, 'precheck_failed'):
            a.run(ident)
        self.assertFalse((a.STATE / ident / 'attempt.json').exists())
        self.assertEqual((self.file.read_text(), a.status(ident)), ('old\n', 'waiting_owner:approved'))
        self.hooks['precheck'] = lambda: self.codes.update(precheck=0)
        self.assertEqual((a.run(ident), len(self.sent)), ('applied', 1))
        with self.assertRaisesRegex(ValueError, 'plan_consumed'):
            a.run(ident)

    def test_drift_during_the_precheck_stops_before_the_attempt(self):
        ident = self.plan(scripts=('precheck', 'apply', 'check', 'rollback'))
        self.hooks['precheck'] = lambda: self.file.write_text('other\n') if self.sent else None
        with self.assertRaisesRegex(ValueError, 'baseline_changed'):
            a.run(ident)
        self.assertEqual(self.file.read_text(), 'other\n')
        self.assertFalse((a.STATE / ident / 'attempt.json').exists())

    def test_window_closing_during_the_precheck_stops(self):
        ident = self.plan(scripts=('precheck', 'apply', 'check', 'rollback'))
        late = time.time() + 1000
        self.hooks['precheck'] = lambda: self.sent and self.enterContext(patch.object(a.time, 'time', lambda: late))
        with self.assertRaisesRegex(ValueError, 'request_expired'):
            a.run(ident)
        self.assertEqual(self.file.read_text(), 'old\n')

    def test_expired_refused_or_foreign_requests_are_not_reused(self):
        ident = self.plan()
        self.answer = None
        request = a.ask(ident)
        self.assertEqual(a.reusable(ident), request)
        with patch.object(a, 'binding', lambda plan: ['another program']):
            self.assertIsNone(a.reusable(ident))
        with patch.object(a.time, 'time', lambda: request['expires_at'] - 5):
            self.assertEqual(a.reusable(ident), request)
        with patch.object(a.time, 'time', lambda: request['expires_at']):
            self.assertIsNone(a.reusable(ident))
        self.answer = 'declined'
        self.push(request)
        self.assertIsNone(a.reusable(ident))

    def test_a_later_refusal_beats_a_kept_approval(self):
        scripts = ('precheck', 'apply', 'check', 'rollback')
        kept = self.plan(scripts=scripts)
        self.hooks['precheck'] = lambda: self.codes.update(precheck=int(bool(self.sent)))
        with patch.multiple(a, PRECHECK_PAUSE=0, PRECHECK_RETRY=0.05), self.assertRaisesRegex(ValueError, 'precheck_failed'):
            a.run(kept)
        self.hooks['precheck'] = lambda: self.codes.update(precheck=0)
        self.answer = 'declined'
        for changes in ({'reason': 'reworded', 'scripts': scripts}, {'scripts': scripts[1:]}):
            with self.subTest(changes=changes):
                other = self.plan(**changes)
                if changes.get('reason'):
                    self.assertEqual(a.run(other), 'declined')
                with self.assertRaisesRegex(ValueError, 'plan_declined'):
                    a.run(other)
        with self.assertRaisesRegex(ValueError, 'plan_declined'):
            a.run(kept)
        self.assertEqual(self.file.read_text(), 'old\n')

    def test_limits_reach_only_the_precheck(self):
        calls = []
        base = a.STATE / self.plan()
        with patch.object(a, 'execute', EXECUTE), patch.object(
                a, 'systemd', lambda *args: calls.append(args) or subprocess.CompletedProcess(args, 0, b'')):
            for name in ('precheck', 'apply'):
                a.execute(base, name, base)
        # systemd keeps the last value of a repeated property.
        self.assertEqual([[v for v in c if v.startswith('RuntimeMaxSec')][-1] for c in calls], ['RuntimeMaxSec=60', 'RuntimeMaxSec=240'])
        self.assertEqual(['ProtectSystem=strict' in c for c in calls], [True, False])

    def test_precheck_alone_or_unknown_script(self):
        self.plan(scripts=('precheck',))
        with self.assertRaisesRegex(ValueError, 'check_and_rollback_required'):
            self.plan(scripts=('precheck', 'apply'))
        with self.assertRaisesRegex(ValueError, 'plan_refused'):
            self.plan(scripts=('other',))

    def test_silence_changes_nothing_and_blocks_a_second_request(self):
        plan = self.plan()
        self.answer = None
        # The short polling window ends before the request expires. Hold the
        # clock still while preparing the second plan, even on a busy runner.
        with patch.object(a, 'WAIT', 1), patch.object(a.time, 'time', return_value=time.time()) as clock:
            self.assertEqual(a.run(plan), 'expired')
            self.assertEqual(a.status(plan), 'waiting_owner:pending')
            with self.assertRaisesRegex(ValueError, 'request_already_active'):
                a.run(self.plan(reason='second'))
            self.assertEqual(len(self.sent), 1)
            clock.return_value = self.sent[0]['expires_at']
            self.assertEqual(a.status(plan), 'prepared')
        self.assertEqual(self.file.read_text(), 'old\n')

    def test_refusal_is_final_also_when_the_plan_is_reworded(self):
        plan = self.plan()
        self.answer = 'declined'
        with patch.object(a, 'WAIT', 3):
            self.assertEqual(a.run(plan), 'declined')
            self.answer = 'approved'
            with patch.object(a.time, 'time', lambda now=time.time: now() + 10):
                self.assertEqual(a.status(plan), 'declined')
                for again in (plan, self.plan(reason='other words')):
                    with self.assertRaisesRegex(ValueError, 'plan_declined'):
                        a.run(again)
        self.assertEqual((self.file.read_text(), len(self.sent)), ('old\n', 1))

    def test_no_shared_daily_ceiling_for_distinct_plans(self):
        self.assertIsNone(a.CHANNEL_DAILY)
        large_history = [{'issued_at': time.time() - 3600, 'expires_at': time.time() - 2700}] * 10000
        with patch.object(a, 'channel_requests', return_value=large_history):
            self.assertEqual(a.run(self.plan()), 'applied')
            self.assertEqual(len(self.sent), 1)
            self.assertEqual(len(self.shown), 1)

    def test_gate_cycle_above_former_shared_ceiling(self):
        self.gate_fixture()
        history = [{'issued_at': time.time() - 3600, 'expires_at': time.time() - 2700}] * 41
        with patch.object(a, 'channel_requests', return_value=history):
            start = self.gate_plan()
            ref = self.receipt['plan_sha256']
            self.assertEqual(a.run(start), 'applied')
            self.assertTrue(self.marker.exists())
            end = self.gate_plan(action='release', engagement=ref)
            self.assertEqual(a.run(end), 'applied')
            self.assertFalse(self.marker.exists())
            self.assertEqual([x['level'] for x in self.sent], ['high', 'high'])
        self.assertEqual([x['confirmation'] for x in self.sent], ['single_v1', 'single_v1'])
        self.assertNotEqual(self.sent[0]['operation_id'], self.sent[1]['operation_id'])

    def test_requests_are_limited(self):
        plan = self.plan()
        self.answer = None
        with patch.object(a, 'WAIT', 0.01):
            for _ in range(a.PLAN_DAILY):
                self.assertEqual(a.run(plan), 'expired')
                time.sleep(0.02)
            with self.assertRaisesRegex(ValueError, 'request_limit'):
                a.run(plan)
            with patch.object(a, 'CHANNEL_DAILY', 3), self.assertRaisesRegex(ValueError, 'request_limit'):
                a.transport_test('medium')
        self.assertEqual(len(self.sent), a.PLAN_DAILY)

    def test_approval_never_fits_another_plan(self):
        first, second = self.plan(), self.plan(reason='second')
        request = a.ask(first)
        with self.assertRaisesRegex(ValueError, 'plan_changed'):
            a.apply(second, request)
        self.assertEqual(self.file.read_text(), 'old\n')

    def test_drift_after_approval_stops(self):
        plan = self.plan()
        request = a.ask(plan)
        self.file.write_text('someone else\n')
        with self.assertRaisesRegex(ValueError, 'baseline_changed'):
            a.apply(plan, request)
        self.assertEqual(self.file.read_text(), 'someone else\n')

    def test_sealed_source_change_stops(self):
        plan = self.plan()
        (a.STATE / plan / 'source/tool.sh').write_text('other\n')
        with self.assertRaisesRegex(ValueError, 'source_changed'):
            a.run(plan)
        self.assertEqual(self.sent, [])

    def test_forged_decision_is_refused(self):
        plan = self.plan()
        self.answer = None
        request = a.ask(plan)
        mobile.record_decision(request, 'approved', 'ha', b'someone else', ['d' * 64])
        with self.assertRaisesRegex(ValueError, 'owner_response_invalid'):
            a.apply(plan, request)
        self.assertEqual(self.file.read_text(), 'old\n')

    def test_failed_check_restores(self):
        plan = self.plan(('apply', 'check', 'rollback'))
        self.codes['check'] = 1
        self.assertEqual(a.run(plan), 'rolled_back')
        self.assertEqual((self.file.read_text(), a.live(self.file)[1]), ('old\n', 0o755))
        self.assertEqual(self.ran, ['apply', 'check'] + ['stop', 'is-active'] * 3 + ['rollback'])
        with self.assertRaisesRegex(ValueError, 'nothing_to_roll_back'):
            a.rollback(plan)

    def test_new_and_removed_files(self):
        extra = self.house / 'scripts/extra.sh'
        body = b'new\n'
        plan = self.plan(files=[
            {'path': str(extra), 'before': None, 'after': [a.sha(body), 0o644, *ME], 'source': 'tool.sh'},
            {'path': str(self.file), 'before': a.live(self.file), 'after': None, 'source': None}])
        self.assertEqual(a.run(plan), 'applied')
        self.assertTrue(extra.exists() and not self.file.exists())
        self.assertEqual(a.rollback(plan), 'rolled_back')
        self.assertTrue(not extra.exists() and self.file.read_text() == 'old\n')
        self.assertEqual(a.status(plan), 'rolled_back')

    def test_rollback_keeps_later_work(self):
        plan = self.plan()
        a.run(plan)
        self.file.write_text('later\n')
        with self.assertRaisesRegex(ValueError, 'baseline_changed'):
            a.rollback(plan)
        self.assertEqual(self.file.read_text(), 'later\n')

    def guarded_flow_plan(self):
        control = self.house / 'usr/local/lib/raspberry-nodered-admin/engine.py'
        control.parent.mkdir(parents=True)
        self.file.rename(control)
        self.file = control
        self.flow = self.house / 'nodered' / 'flows.json'
        self.flow.parent.mkdir()
        self.flow.write_text('[{"id": "baseline"}]\n')
        return self.plan(scripts=('apply', 'check', 'rollback'), domain='access',
                         rollback_flow_sha256=[a.digest([{'id': 'baseline'}]),
                                               a.digest([{'id': 'reversed'}])])

    def test_rollback_keeps_controls_until_the_flow_is_reversed(self):
        plan = self.guarded_flow_plan()
        self.assertEqual(a.run(plan), 'applied')
        self.flow.write_text('[{"id": "forward"}]')
        with self.assertRaisesRegex(ValueError, 'rollback_flow_changed'):
            a.rollback(plan)
        self.assertEqual(self.file.read_text(), 'new\n')
        self.assertEqual(a.status(plan), 'applied')
        self.assertNotIn('rollback', self.ran)

        self.flow.write_text('[{"id": "reversed"}]\n')
        self.assertEqual(a.rollback(plan), 'rolled_back')
        self.assertEqual(self.file.read_text(), 'old\n')
        self.assertIn('rollback', self.ran)

    def test_automatic_restore_keeps_controls_on_flow_drift(self):
        plan = self.guarded_flow_plan()
        self.hooks['check'] = lambda: self.flow.write_text('[{"id": "forward"}]')
        self.codes['check'] = 1
        self.assertEqual(a.run(plan), 'needs_person')
        base, _ = a.load(plan)
        self.assertEqual(a.read_json(base / 'result.json')['reason'],
                         'check_failed; rollback_flow_changed')
        self.assertEqual(self.file.read_text(), 'new\n')
        self.assertNotIn('rollback', self.ran)

    def test_guarded_plan_checks_the_baseline_before_the_request(self):
        plan = self.guarded_flow_plan()
        self.flow.write_text('[{"id": "forward"}]')
        with self.assertRaisesRegex(ValueError, 'rollback_flow_changed'):
            a.run(plan)
        self.assertFalse(self.sent)
        self.assertEqual(self.file.read_text(), 'old\n')

    def test_rollback_graph_guard_is_limited_to_node_red_controls(self):
        with self.assertRaisesRegex(ValueError, 'rollback_flow_scope_invalid'):
            self.plan(domain='access', rollback_flow_sha256=[a.digest([])])

    def test_interruption_is_uncertain_and_never_repeats(self):
        plan = self.plan()
        with patch.object(a, 'place', side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            a.run(plan)
        self.assertEqual(a.status(plan), 'uncertain')
        with self.assertRaisesRegex(ValueError, 'plan_consumed'):
            a.run(plan)
        self.assertEqual(a.rollback(plan), 'rolled_back')

    def test_busy_house_waits_then_gives_up(self):
        plan = self.plan()
        request = a.ask(plan)
        with open(a.HOUSE_LOCK) as held, patch.object(a.time, 'sleep', lambda _: None):
            a.fcntl.flock(held, a.fcntl.LOCK_EX)
            with self.assertRaisesRegex(ValueError, 'house_busy'):
                a.apply(plan, dict(request, expires_at=time.time() + 5.2))
        self.assertEqual(self.file.read_text(), 'old\n')

    def test_someone_else_writing_during_the_change_keeps_their_work(self):
        other = self.house / 'scripts/other.sh'
        other.write_text('other\n')
        entry = [a.sha(b'new\n'), 0o755, *ME]
        real = a.place
        for change in ('replace', 'remove'):
            with self.subTest(change):
                self.file.write_text('old\n')
                self.file.chmod(0o755)
                plan = self.plan(reason=change, files=[
                    {'path': str(self.file), 'before': a.live(self.file), 'after': entry, 'source': 'tool.sh'},
                    {'path': str(other), 'before': a.live(other), 'source': None if change == 'remove' else 'tool.sh',
                     'after': None if change == 'remove' else entry}])

                def racing(path, *rest):
                    if path == other:
                        other.write_text('theirs\n')
                    real(path, *rest)
                with patch.object(a, 'place', racing):
                    self.assertEqual(a.run(plan), 'needs_person')
                self.assertEqual(other.read_text(), 'theirs\n')
                self.assertEqual(sorted(p.name for p in other.parent.iterdir()), ['other.sh', 'tool.sh'])
                other.write_text('other\n')
                self.assertEqual(a.rollback(plan), 'rolled_back')
                self.assertEqual(self.file.read_text(), 'old\n')
                for sent in a.STATE.glob('*/requests/*'):
                    sent.unlink()

    def test_interruption_between_files(self):
        extra = self.house / 'scripts/extra.sh'
        entry = [a.sha(b'new\n'), 0o755, *ME]
        plan = self.plan(files=[{'path': str(self.file), 'before': a.live(self.file), 'after': entry, 'source': 'tool.sh'},
                                {'path': str(extra), 'before': None, 'after': entry, 'source': 'tool.sh'}])
        real, calls = a.place, []

        def stop(*args):
            calls.append(1)
            if len(calls) == 2:
                raise KeyboardInterrupt
            real(*args)
        with patch.object(a, 'place', stop), self.assertRaises(KeyboardInterrupt):
            a.run(plan)
        self.assertEqual((a.status(plan), self.file.read_text()), ('uncertain', 'new\n'))
        self.assertEqual(a.rollback(plan), 'rolled_back')
        self.assertEqual((self.file.read_text(), extra.exists()), ('old\n', False))

    def test_failed_way_back_needs_a_person(self):
        plan = self.plan(('apply', 'check', 'rollback'))
        self.codes.update(check=1, rollback=1)
        self.assertEqual(a.run(plan), 'needs_person')
        self.assertIn('check_failed; rollback_failed', (a.STATE / plan / 'result.json').read_text())
        self.codes.clear()
        self.assertEqual(a.rollback(plan), 'rolled_back')

    def test_running_script_blocks_the_way_back(self):
        plan = self.plan(('apply', 'check', 'rollback'))
        self.codes['apply'] = 1
        with patch.object(a, 'systemd', lambda *x: subprocess.CompletedProcess(x, 0, b'deactivating\n')):
            self.assertEqual(a.run(plan), 'needs_person')
        self.assertEqual(self.file.read_text(), 'new\n')

    def test_script_changed_while_waiting_is_not_run(self):
        plan = self.plan(('apply', 'check', 'rollback'))
        self.hooks['apply'] = lambda: (a.STATE / plan / 'source/check').write_text('other\n')
        self.assertEqual(a.run(plan), 'rolled_back')
        self.assertNotIn('check', self.ran)
        self.assertEqual(self.file.read_text(), 'old\n')

    def test_old_change_needs_a_new_plan_to_go_back(self):
        plan = self.plan()
        a.run(plan)
        self.file.write_text('theirs\n')
        with self.assertRaisesRegex(ValueError, 'baseline_changed'):
            a.rollback(plan)
        self.assertEqual(a.status(plan), 'applied')
        self.file.write_text('new\n')
        with patch.object(a.time, 'time', lambda now=time.time: now() + a.DAY + 1):
            with self.assertRaisesRegex(ValueError, 'new_plan_required'):
                a.rollback(plan)
        self.assertEqual(self.file.read_text(), 'new\n')

    def test_terminal_answers_when_the_push_is_down(self):
        plan = self.plan()
        self.answer = 'offline'
        request = a.ask(plan)
        self.assertEqual(a.status(plan), 'waiting_owner:pending')
        mobile.record_decision(request, 'approved', 'ha', OWNER.encode(), ['d' * 64])
        self.assertEqual(a.wait(request), 'approved')
        self.assertEqual(a.apply(plan, request), 'applied')

    def test_links_attributes_and_container_mounts(self):
        folder, moved = self.house / 'scripts', self.root / 'moved'
        plan = self.plan()
        folder.rename(moved)
        folder.symlink_to(moved)
        with self.assertRaisesRegex(ValueError, 'target_refused'):
            a.ask(plan)
        folder.unlink()
        moved.rename(folder)
        with patch.object(a.os, 'listxattr', lambda _: ['system.posix_acl_access']):
            with self.assertRaisesRegex(ValueError, 'extended_attributes_refused'):
                a.ask(plan)
        process = self.root / 'proc/12'
        (process / 'ns').mkdir(parents=True)
        (process / 'ns/mnt').symlink_to('mnt:[1]')
        (process / 'mountinfo').write_text('1 1 8:1 / / rw\n2 1 8:1 /house/scripts/tool.sh /app/tool.sh rw\n')
        with self.assertRaisesRegex(ValueError, 'container_mount_needs_script'):
            a.ask(plan)
        self.assertEqual(self.sent, [])

    def test_mount_is_still_found_after_a_replacement(self):
        process = self.root / 'proc/12'
        (process / 'ns').mkdir(parents=True)
        (process / 'ns/mnt').symlink_to('mnt:[1]')
        for name in ('tool.sh', f'.tool.sh.{a.LEFT}-{"a" * 16}'):
            (process / 'mountinfo').write_text(f'2 1 8:1 /house/scripts/{name}//deleted /app/tool.sh rw\n')
            with self.subTest(name), self.assertRaisesRegex(ValueError, 'container_mount_needs_script'):
                a.ask(self.plan())

    def test_inherited_acl_is_refused_before_the_swap(self):
        plan, real = self.plan(), os.listxattr
        def listed(fd):
            name = os.readlink(f'/proc/self/fd/{fd}')
            return ['system.posix_acl_access'] if a.LEFT in name else real(fd)
        with patch.object(a.os, 'listxattr', listed):
            self.assertEqual(a.run(plan), 'rolled_back')
        self.assertEqual((self.file.read_text(), len(list(self.file.parent.iterdir()))), ('old\n', 1))

    def test_failed_manual_way_back_is_not_reported_as_applied(self):
        plan = self.plan(('apply', 'check', 'rollback'))
        self.assertEqual(a.run(plan), 'applied')
        self.codes['rollback'] = 1
        with self.assertRaisesRegex(ValueError, 'rollback_failed'):
            a.rollback(plan)
        self.assertEqual(a.status(plan), 'uncertain')
        self.codes.clear()
        with patch.object(a.time, 'time', lambda now=time.time: now() + a.DAY + 1):
            self.assertEqual(a.rollback(plan), 'rolled_back')
        self.assertEqual(a.status(plan), 'rolled_back')

    def test_leftovers_of_an_interrupted_swap(self):
        plan = self.plan()
        self.assertEqual(a.run(plan), 'applied')
        mine, theirs = (self.file.parent / f'.tool.sh.{a.LEFT}-{n * 16}' for n in 'ab')
        for path, body in ((mine, 'old\n'), (theirs, 'theirs\n')):
            path.write_text(body)
            path.chmod(0o755)
        self.assertEqual(a.rollback(plan), 'rolled_back')
        self.assertEqual((mine.exists(), theirs.exists()), (False, True))

    def test_an_unreadable_record_does_not_close_the_channel(self):
        self.answer = 'declined'
        self.assertEqual(a.run(self.plan()), 'declined')
        for record in a.c.OWNER_STATE.glob('*.json'):
            os.link(record, self.root / 'second')
        self.answer = 'approved'
        for sent in a.STATE.glob('*/requests/*'):
            sent.write_text(json.dumps({**json.loads(sent.read_text()), 'expires_at': time.time() - 1}))
        self.file.write_text('older\n')
        self.assertEqual(a.run(self.plan(reason='another change')), 'applied')

    def test_an_answered_request_does_not_hold_the_next_plan(self):
        self.assertEqual(a.run(self.plan()), 'applied')
        self.file.write_text('older\n')
        self.assertEqual(a.run(self.plan(reason='next')), 'applied')

    def test_check_alone_is_announced_and_rollback_alone_is_refused(self):
        self.assertEqual(a.run(self.plan(('check',))), 'applied')
        self.assertIn('executa programa como administrador', self.shown[0]['message'])
        with self.assertRaisesRegex(ValueError, 'check_and_rollback_required'):
            self.plan(('check', 'rollback'))

    def test_risk_is_only_raised(self):
        def risk(path='homeassistant/dashboards/a.yaml', before=None, mode=0o644, **changes):
            after = changes.pop('after', ['d' * 64, mode, *ME])
            item = {'path': str(self.house / path), 'before': before, 'after': after}
            return a.level({'domain': 'home-assistant', 'risk': 'medium', 'files': [item], 'scripts': {}, **changes})
        old = ['e' * 64, 0o644, *ME]
        for medium in (risk(), risk(before=old), risk('docs/a.md')):
            self.assertEqual(medium, 'medium')
        for high in (risk(risk='high'), risk(domain='access'), risk(domain='deployment'), risk(scripts={'check': {}}),
                     risk('homeassistant/www/a.js'), risk('scripts/a.sh'), risk(before=old, after=None),
                     risk(mode=0o777), risk(before=old, mode=0o600)):
            self.assertEqual(high, 'high')

    def test_refused_targets_and_plans(self):
        for path in ('/etc/passwd', 'scripts/tool.sh', f'{self.house}/../x', *(f'{self.house}/{x}' for x in (
                '.git/config', 'homeassistant/.storage/x', '.env', 'homeassistant/secrets.yaml', 'nodered/flows.json',
                '.daily-maintenance.lock', 'mosquitto/config/passwd', 'zigbee2mqtt/configuration.yaml',
                'bindings/private/x', '.ssh/authorized_keys', 'homeassistant/.cloud/x',
                'homeassistant/.git-backup-trigger/requested', '.local-state/x', 'homeassistant/home-assistant_v2.db'))):
            with self.subTest(path), self.assertRaisesRegex(ValueError, 'target_refused'):
                a.target(path)
        for change in ({'domain': 'node-red'}, {'domain': 'test'}, {'domain': 'home-assistant'}, {'risk': 'low'},
                       {'schema': 2}, {'summary': {'pt-BR': 'x' * 241, 'en': 'x'}},
                       {'summary': {'pt-BR': '😀' * 240, 'en': '😀' * 240}, 'files': [
                           {'path': f'{self.house}/scripts/{n * 80}', 'before': None, 'source': 'tool.sh',
                            'after': [a.sha(b'new\n'), 0o644, *ME]} for n in '€∑∞']}, {'files': []},
                       {'review': {'verdict': 'pending', 'reviewer': 'r', 'source': 'review.md', 'sha256': a.sha(b'ok')}},
                       {'review': {'verdict': 'approved', 'reviewer': 'r', 'source': 'review.md', 'sha256': '0' * 64}}):
            with self.subTest(change), self.assertRaises(ValueError):
                self.plan(**change)
        with self.assertRaisesRegex(ValueError, 'check_and_rollback_required'):
            self.plan(('apply', 'rollback'))
        with patch.object(a, 'LOCKED', a.re.compile(b'check')), self.assertRaisesRegex(ValueError, 'script_needs_house_lock'):
            self.plan(('check',))

    def test_system_files_cannot_be_presented_as_something_else(self):
        def refused(path, domain):
            item = {'path': path, 'before': None, 'after': ['d' * 64, 0o644, 0, 0]}
            with self.assertRaisesRegex(ValueError, 'domain_refused'):
                a.coherent({'domain': domain, 'files': [item]})
        refused('/etc/systemd/system/x.service', 'backup')
        refused('/usr/local/lib/raspberry-nodered-admin/policy.json', 'maintenance')
        files = [{'path': f'/x/{n}', 'after': None if n == 'd' else 1} for n in 'abcd']
        files.append({'path': '/usr/local/sbin/aprovar-nodered', 'after': 1})
        self.assertEqual(a.facts({'files': files, 'scripts': {'apply': 1}})['pt-BR'],
                         'Alcance: 5 arquivo(s) (/usr/local/sbin/aprovar-nodered, /x/d, /x/a e mais 2); 1 removido(s); '
                         'executa programa como administrador; altera o controle de aprovação.')

    @unittest.skipUnless(shutil.which('systemd-run') and os.environ.get('XDG_RUNTIME_DIR'), 'no user manager')
    def test_real_unit_is_stopped_after_its_client_dies(self):
        base, out = a.STATE / ('f' * 32), self.root / 'late'
        real = ['systemd-run', '--user', '--quiet', '--collect', '--unit', a.unit(base, 'apply'), '/bin/sh', '-c',
                f'sleep 3; touch {out}']
        if subprocess.run(real, capture_output=True).returncode:
            self.skipTest('no user manager')
        def user(*args):
            return subprocess.run(['systemctl', '--user', *args[1:]], capture_output=True)
        with patch.object(a, 'systemd', user):
            a.stopped(base)
        time.sleep(3.2)
        self.assertFalse(out.exists())

    def test_transport_test_is_labelled_and_inert(self):
        self.assertEqual(a.transport_test('high'), 'approved')
        self.assertTrue(all(m['title'].startswith('TESTE: ') and 'Nenhuma mudança' in m['message']
                            and 'Revisão técnica' not in m['message'] for m in self.shown))
        self.assertEqual(self.file.read_text(), 'old\n')
        self.assertEqual(self.ran, [])

    def test_node_red_request_keeps_its_text(self):
        request = dict(operation_id='1' * 32, level='high', summary={'pt-BR': 'Avisos', 'en': 'Alerts'},
                       issued_at=time.time() - 1, expires_at=time.time() + 60, binding_sha256='a' * 64)
        text = mobile.prompt(request)
        self.assertEqual(text['title'], 'Node-RED: risco alto · 11111111')
        self.assertTrue(text['message'].startswith('Revisão técnica concluída. Avisos '))
        for bad in ({'domain': 'other'}, {'domain': None}, {'extra': 1}, {'facts': 'x'}, {'facts': {'pt-BR': 'x' * 401, 'en': 'x'}}):
            with self.assertRaises(ValueError):
                mobile.validate_request({**request, **bad}, time.time())


if __name__ == '__main__':
    unittest.main()
