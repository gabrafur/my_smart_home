"""Isolated tests. No root, network, device, house file or real approval."""
import asyncio
import json
import os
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
        self.answer, self.sent, self.ran, self.codes, self.hooks, self.root = 'approved', [], [], {}, {}, root
        pins = {'ha': a.sha(OWNER.encode()), 'terminal': 'b' * 64}
        for item in (patch.multiple(a, STATE=root / 'state', REQUESTS=root / 'requests', HOUSE=self.house,
                                    HOUSE_LOCK=self.house / '.daily-maintenance.lock', ROOTS=(self.house,),
                                    PROC=root / 'proc', systemd=self.systemd, responder=lambda: ME[0],
                                    execute=self.execute),
                     patch.multiple(a.c, OWNER_STATE=root / 'owner', owner_identities=lambda: pins,
                                    atomic_create=lambda p, v: a.write_new(p, a.raw(v)), ask_owner=self.push),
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

    def plan(self, scripts=(), files=None, **changes):
        new = b'new\n'
        (self.package / 'source/review.md').write_bytes(b'ok')
        (self.package / 'source/tool.sh').write_bytes(new)
        found = {}
        for name in scripts:
            body = (name + '\n').encode()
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

    def test_exact_plan_is_applied_once_after_two_confirmations(self):
        plan = self.plan(('check',))
        self.assertEqual(self.file.read_text(), 'old\n')
        self.assertEqual(a.status(plan), 'prepared')
        self.assertEqual(a.run(plan), 'applied')
        self.assertEqual((self.file.read_text(), a.live(self.file)[1]), ('new\n', 0o755))
        self.assertEqual([m['title'].split(':')[0] for m in self.shown], ['Backup', 'Backup'])
        self.assertIn('Troca o script. Alcance: 1 arquivo(s) (scripts/tool.sh); '
                      'executa programa como administrador.', self.shown[0]['message'])
        self.assertEqual(self.ran, ['check'])
        self.assertEqual(a.status(plan), 'applied')
        with self.assertRaisesRegex(ValueError, 'plan_consumed'):
            a.run(plan)
        with self.assertRaisesRegex(ValueError, 'plan_consumed'):
            self.file.write_text('old\n'), a.apply(plan, self.sent[0])

    def test_silence_changes_nothing_and_blocks_a_second_request(self):
        plan = self.plan()
        self.answer = None
        with patch.object(a, 'WAIT', 0.2):
            self.assertEqual(a.run(plan), 'expired')
            with self.assertRaisesRegex(ValueError, 'request_already_active'):
                a.run(self.plan(reason='second'))
        time.sleep(0.25)
        self.assertEqual(self.file.read_text(), 'old\n')
        self.assertEqual(a.status(plan), 'prepared')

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
        mobile.record_decision(request, 'approved', 'ha', b'someone else', ['d' * 64, 'e' * 64])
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
        mobile.record_decision(request, 'approved', 'ha', OWNER.encode(), ['d' * 64, 'e' * 64])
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
