"""Isolated tests for closed administrative operations."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import stat
import subprocess
import unittest
from unittest.mock import patch

import test_admin_approval as fixtures

a = fixtures.a


class Interrupted(BaseException):
    pass


class Operations(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.Approval()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.addCleanup(self.fixture.tearDown)
        self.root = self.fixture.root
        self.policy = self.root / 'etc/sudoers.d'
        self.policy.mkdir(parents=True)
        self.sudo_rule = self.policy / '99-fixture-subject-admin'
        order = self.root / 'order.json'
        order.write_bytes(a.raw({'booking_seconds': 60, 'preferred': []}))
        self.policy_output = lambda: b'fixture sudo privileges'
        self.enterContext(patch.multiple(a, SUDO_RULE_PATH_SHA256=a.sha(str(self.sudo_rule).encode()),
                                        QUEUE_ORDER=order, QUEUE_PROGRAM=Path(a.__file__).with_name('deployment_queue.py'),
                                        operation_command=self.command))
        self.enterContext(patch.object(a.c, 'checked_read',
                                      lambda path, mode=0o600, maximum=262144: path.read_bytes()))
        self.fake_ownership()

    def command(self, *args):
        if args == ('/usr/sbin/visudo', '-c'):
            return subprocess.CompletedProcess(args, 0)
        if args == ('/usr/bin/sudo', '-n', '-ll', '-U', 'fixture-subject'):
            return subprocess.CompletedProcess(args, 0, self.policy_output())
        raise AssertionError(args)

    def fake_ownership(self):
        # File contents, renames, modes and inodes are real. Simulate only
        # privileged ownership for operation targets, never for sealed state.
        original_fstat, original_stat = os.fstat, os.stat
        owners = {}
        roots = (self.policy, a.HOUSE)

        def emulate(info, path):
            path = Path(path)
            if not any(root == path or root in path.parents for root in roots):
                return info
            fields = list(info)
            fields[4:6] = owners.get((info.st_dev, info.st_ino), (0, 0))
            return os.stat_result(fields)

        def fd_path(fd):
            return os.readlink(f'/proc/self/fd/{fd}')

        def fstat(fd):
            return emulate(original_fstat(fd), fd_path(fd))

        def stat_path(path, *, dir_fd=None, follow_symlinks=True):
            info = original_stat(path, dir_fd=dir_fd, follow_symlinks=follow_symlinks)
            location = Path(fd_path(dir_fd)) / path if dir_fd is not None else path
            return emulate(info, location)

        def fchown(fd, uid, gid):
            path = Path(fd_path(fd))
            if any(root in path.parents for root in roots):
                info = original_fstat(fd)
                owners[(info.st_dev, info.st_ino)] = uid, gid
                return
            original_fchown(fd, uid, gid)

        original_fchown = os.fchown
        self.enterContext(patch.multiple(os, fstat=fstat, stat=stat_path, fchown=fchown))

    def sudo_plan(self, body=b'private fixture rule\n'):
        with self.sudo_rule.open('wb') as stream:
            stream.write(body)
            os.fchown(stream.fileno(), 0, 0)
            os.fchmod(stream.fileno(), 0o640)
        pin = a.sha(body)
        return self.fixture.plan(domain='access', operation={'name': 'sudo-mode'},
                                 files=[dict(path=str(self.sudo_rule), before=[pin, 0o640, 0, 0],
                                             after=[pin, 0o440, 0, 0], source=None)])

    def queued(self, plan):
        result = a.queued_run(plan)
        self.assertEqual(result, 'applied', a.receipt(plan))
        with a.deployment_queue() as queue:
            return queue.lookup('authority', 'legacy-admin:' + a.digest(a.load(plan)[1]))['id']

    def job(self, job_id):
        with a.exclusive(0), a.deployment_queue() as queue:
            queue.refresh()
            return queue.public(queue.lookup('id', job_id))

    def mode(self, path):
        return stat.S_IMODE(path.stat().st_mode)

    def test_sudo_mode_preserves_inode_bytes_and_never_backs_up_rule(self):
        plan = self.sudo_plan()
        original = self.sudo_rule.read_bytes(), self.sudo_rule.stat().st_ino
        self.assertEqual(a.run(plan), 'applied')
        self.assertEqual(self.mode(self.sudo_rule), 0o440)
        self.assertEqual((self.sudo_rule.read_bytes(), self.sudo_rule.stat().st_ino), original)
        self.assertEqual(a.rollback(plan), 'rolled_back')
        self.assertEqual(self.mode(self.sudo_rule), 0o640)
        self.assertEqual((self.sudo_rule.read_bytes(), self.sudo_rule.stat().st_ino), original)
        self.assertEqual(list((a.STATE / plan / 'backup').iterdir()), [])
        self.assertNotIn('private fixture rule', a.receipt(plan))

    def test_sudo_mode_auto_restores_on_policy_change(self):
        plan = self.sudo_plan()
        self.policy_output = lambda: str(self.mode(self.sudo_rule)).encode()
        self.assertEqual(a.run(plan), 'rolled_back')
        self.assertEqual(self.mode(self.sudo_rule), 0o640)
        self.assertEqual(json.loads(a.receipt(plan))['reason'], 'sudo_policy_changed')

    def test_sudo_rule_hard_link_cannot_be_changed(self):
        plan = self.sudo_plan()
        alias = self.policy / 'alias'
        os.link(self.sudo_rule, alias)
        with self.assertRaisesRegex(ValueError, 'file_refused'):
            a.run(plan)
        self.assertEqual(self.mode(alias), 0o640)
        self.assertEqual(self.fixture.sent, [])

    def test_partial_sudo_mode_can_always_release_its_turn_after_io_recovers(self):
        chmod, fsync = os.fchmod, os.fsync

        def sudo_fd(fd):
            return os.readlink(f'/proc/self/fd/{fd}') == str(self.sudo_rule)

        for state in ('uncertain', 'needs_person'):
            for mode in (0o640, 0o440):
                with self.subTest(state=state, mode=oct(mode)):
                    body = f'fixture {state} {mode}\n'.encode()
                    plan = self.sudo_plan(body)
                    inode = self.sudo_rule.stat().st_ino

                    def fail_fsync(fd):
                        if sudo_fd(fd):
                            if state == 'uncertain' and mode == 0o440:
                                raise Interrupted
                            raise OSError('simulated I/O error')
                        return fsync(fd)

                    def fail_chmod(fd, new_mode):
                        if sudo_fd(fd) and mode == 0o440 and new_mode == 0o640:
                            raise OSError('simulated I/O error before restoring mode')
                        return chmod(fd, new_mode)

                    if state == 'uncertain' and mode == 0o640:
                        self.queued(plan)
                        with patch.object(os, 'fsync', fail_fsync), self.assertRaises(a.AdministrativeQueueRefused):
                            a.queued_followup('rollback', plan)
                    else:
                        with patch.multiple(os, fsync=fail_fsync, fchmod=fail_chmod):
                            if state == 'uncertain':
                                with self.assertRaises(Interrupted):
                                    a.queued_run(plan)
                            else:
                                self.assertEqual(a.queued_run(plan), 'needs_person')

                    self.assertEqual(a.status(plan), state)
                    self.assertEqual(self.mode(self.sudo_rule), mode)
                    with a.deployment_queue() as queue:
                        job, = (row for row in queue.active() if row.get('plan_id') == plan)
                    self.assertEqual(self.job(job['id'])['state'], 'reconcile')
                    synced = []

                    def track_fsync(fd):
                        if sudo_fd(fd):
                            synced.append(True)
                        return fsync(fd)

                    with patch.object(os, 'fsync', track_fsync):
                        self.assertEqual(a.queued_followup('rollback', plan), 'rolled_back')
                    self.assertTrue(synced)
                    self.assertEqual(self.job(job['id'])['state'], 'reconciled')
                    self.assertEqual(a.status(plan), 'rolled_back')
                    self.assertEqual(self.mode(self.sudo_rule), 0o640)
                    self.assertEqual((self.sudo_rule.read_bytes(), self.sudo_rule.stat().st_ino), (body, inode))

    def test_reverted_rule_allows_new_plan_before_queue_refresh(self):
        previous = self.sudo_plan()
        self.assertEqual(a.run(previous), 'applied')
        self.assertEqual(a.rollback(previous), 'rolled_back')
        with a.deployment_queue() as queue:
            authority = 'legacy-admin:' + a.digest(a.load(previous)[1])
            job = queue.lookup('authority', authority)
            self.assertEqual(job['state'], 'admin')

        replacement = b'revised fixture rule\n'
        current = self.sudo_plan(replacement)
        request = a.ask(current)
        self.assertEqual(a.apply(current, request), 'applied')
        self.assertEqual(self.sudo_rule.read_bytes(), replacement)
        self.assertEqual(self.mode(self.sudo_rule), 0o440)
        self.assertEqual(a.status(previous), 'rolled_back')
        self.assertEqual(self.job(job['id'])['state'], 'reconciled')

    def test_new_targets_require_a_closed_operation(self):
        for path in ('/etc/sudoers.d/99-fixture-subject-admin', a.HOUSE / '.ssh/authorized_keys',
                     a.HOUSE / '.local-state/offsite-stage-receipt'):
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, 'target_refused'):
                self.fixture.plan(domain='access', files=[
                    dict(path=str(path), source='tool.sh', before=None, after=['1' * 64, 0o600, 0, 0])])
        for operation in ({'name': 'unknown'}, {'name': 'stage-receipt-dir'}):
            with self.assertRaisesRegex(ValueError, 'operation_refused'):
                self.fixture.plan(domain='access', operation=operation, files=[])

    def test_receipt_and_status_are_read_only_and_report_program_hash(self):
        plan = self.sudo_plan()
        self.assertEqual(a.run(plan), 'applied')

        def snapshot():
            return {path: (path.stat().st_mtime_ns, path.read_bytes())
                    for path in a.STATE.rglob('*') if path.is_file()}

        before = snapshot()
        receipt = json.loads(a.receipt(plan))
        pin = a.sha(Path(a.__file__).read_bytes())
        self.assertEqual(receipt['program_sha256'], pin)
        self.assertEqual(receipt['requests'][0]['decision'], 'approved')
        self.assertTrue(receipt['afterimage'])
        for name in ('attempt.json', 'result.json'):
            self.assertEqual(json.loads(before[a.STATE / plan / name][1])['program_sha256'], pin)
        self.assertEqual(a.status(plan), 'applied')
        self.assertEqual(snapshot(), before)

    def test_receipt_has_no_afterimage_for_a_fileless_script(self):
        plan = self.fixture.plan(scripts=a.SCRIPTS, files=[])
        self.assertIsNone(json.loads(a.receipt(plan))['afterimage'])
        self.assertEqual(a.run(plan), 'applied')
        self.assertIsNone(json.loads(a.receipt(plan))['afterimage'])

    def test_legacy_plan_digest_and_unstamped_receipt(self):
        plan = self.fixture.plan()
        stored = json.loads((self.fixture.package / 'plan.json').read_bytes())
        original = a.sha(json.dumps(stored, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode())
        self.assertEqual(plan, original[:32])
        self.assertEqual(self.job(self.queued(plan))['state'], 'completed')
        for name in ('attempt.json', 'result.json'):
            path = a.STATE / plan / name
            value = json.loads(path.read_bytes())
            del value['program_sha256']
            path.write_bytes(a.raw(value))
        receipt = json.loads(a.receipt(plan))
        self.assertEqual(receipt['plan_sha256'], original)
        self.assertIsNone(receipt['program_sha256'])

    def test_operation_rechecks_program_bytes_and_protocol_under_lock(self):
        original = Path(a.__file__).read_bytes()
        program = self.root / 'admin_approval.py'
        program.write_bytes(original)
        exclusive = a.exclusive

        @contextmanager
        def replaced_during_wait(deadline):
            with exclusive(deadline):
                program.write_bytes(b'replacement')
                yield

        def expect_program_changed(action):
            with patch.object(a, 'exclusive', replaced_during_wait):
                with self.assertRaisesRegex(ValueError, 'program_changed'):
                    action()
            obsolete = original.replace(a.PROTOCOL.encode(), b'unsupported')
            program.write_bytes(obsolete)
            with patch.object(a, 'LOADED_PROGRAM_SHA256', a.sha(obsolete)):
                with self.assertRaisesRegex(ValueError, 'program_changed'):
                    action()

        with patch.object(a, '__file__', str(program)):
            sudo = self.sudo_plan()
            request = a.ask(sudo)
            expect_program_changed(lambda: a.apply(sudo, request))
            self.assertFalse((a.STATE / sudo / 'attempt.json').exists())
            backup = a.STATE / sudo / 'backup/0'
            backup.write_bytes(original)
            with patch.object(a, '__file__', str(backup)):
                self.assertEqual(a.apply(sudo, request), 'applied')
            expect_program_changed(lambda: a.rollback(sudo))
            self.assertFalse((a.STATE / sudo / 'rollback-started').exists())
            with patch.object(a, '__file__', str(backup)):
                self.assertEqual(a.rollback(sudo), 'rolled_back')

    def test_authorizer_rollback_blocks_applied_operations_only_until_they_are_reverted(self):
        recovery_program = a.HOUSE / 'recovery-program'
        with patch.object(a, 'PROGRAM', self.fixture.file):
            operation = self.sudo_plan()
            control = self.fixture.plan()
            self.assertEqual(a.run(control), 'applied')
            self.assertEqual(a.rollback(control), 'rolled_back')
            control = self.fixture.plan(reason='next adoption')
            self.assertEqual(a.run(control), 'applied')
            self.assertEqual(a.run(operation), 'applied')
            with self.assertRaisesRegex(ValueError, 'operation_in_use'):
                a.rollback(control)
            self.assertFalse((a.STATE / control / 'rollback-started').exists())
            compatible = a.PROTOCOL.encode() + b'\n'
            (self.fixture.package / 'source' / 'recovery').write_bytes(compatible)
            recovery = self.fixture.plan(files=[dict(path=str(recovery_program), source='recovery', before=None,
                                                     after=[a.sha(compatible), 0o600, 0, 0])])
            with patch.object(a, 'PROGRAM', recovery_program):
                with patch.object(a, 'place', side_effect=Interrupted), self.assertRaises(Interrupted):
                    a.run(recovery)
                self.assertEqual(a.rollback(recovery), 'rolled_back')
            self.assertEqual(a.rollback(operation), 'rolled_back')
            self.assertEqual(a.rollback(control), 'rolled_back')

    def test_rollback_checks_the_program_backup_at_its_file_index(self):
        program = self.fixture.file
        previous = b'old ' + a.PROTOCOL.encode() + b'\n'
        current = b'new ' + a.PROTOCOL.encode() + b'\n'
        program.write_bytes(previous)
        (self.fixture.package / 'source' / 'controller').write_bytes(current)
        auxiliary = a.HOUSE / 'auxiliary'
        auxiliary.write_bytes(b'old data\n')
        with patch.object(a, 'PROGRAM', program):
            self.queued(self.sudo_plan())
            plan = self.fixture.plan(domain='access', files=[
                dict(path=str(auxiliary), before=a.live(auxiliary), after=[a.sha(b'new\n'), 0o644, 0, 0],
                     source='tool.sh'),
                dict(path=str(program), before=a.live(program), after=[a.sha(current), 0o755, 0, 0],
                     source='controller')])
            self.queued(plan)
            base = a.STATE / plan
            backup = base / 'backup/1'
            backup.write_bytes(previous + b'# different bytes, same protocol\n')
            with self.assertRaisesRegex(a.AdministrativeQueueRefused, 'operation_in_use'):
                a.queued_followup('rollback', plan)
            self.assertFalse((base / 'rollback-started').exists())
            self.assertEqual(program.read_bytes(), current)
            backup.write_bytes(previous)
            self.assertEqual(a.queued_followup('rollback', plan), 'rolled_back')
            self.assertEqual(program.read_bytes(), previous)
            self.assertEqual(auxiliary.read_bytes(), b'old data\n')

            added = a.HOUSE / 'added-controller'
            with patch.object(a, 'PROGRAM', added):
                creation = self.fixture.plan(domain='access', files=[
                    dict(path=str(added), before=None, after=[a.sha(current), 0o755, 0, 0], source='controller')])
                self.queued(creation)
                with self.assertRaisesRegex(a.AdministrativeQueueRefused, 'operation_in_use'):
                    a.queued_followup('rollback', creation)
                self.assertEqual(added.read_bytes(), current)

    def test_wrapper_and_queue_only_can_change_and_roll_back_while_operation_is_applied(self):
        queue_program = a.HOUSE / 'deployment_queue.py'
        queue_program.write_bytes(a.QUEUE_PROGRAM.read_bytes())
        wrapper = a.HOUSE / 'raspberry-admin-approval'
        wrapper.write_bytes(b'wrapper fixture\n')
        with patch.object(a, 'QUEUE_PROGRAM', queue_program):
            controls = a.authorizer_targets() | {str(wrapper)}
            with patch.object(a, 'authorizer_targets', return_value=controls):
                operation = self.sudo_plan()
                self.queued(operation)
                for path in (wrapper, queue_program):
                    with self.subTest(path=path.name):
                        previous = path.read_bytes()
                        updated = previous + b'# fixture update\n'
                        (self.fixture.package / 'source' / 'update').write_bytes(updated)
                        plan = self.fixture.plan(domain='access', files=[
                            dict(path=str(path), before=a.live(path), after=[a.sha(updated), 0o644, 0, 0],
                                 source='update')])
                        self.queued(plan)
                        self.assertEqual(path.read_bytes(), updated)
                        self.assertEqual(a.queued_followup('rollback', plan), 'rolled_back')
                        self.assertEqual(path.read_bytes(), previous)
                        self.assertEqual(a.status(operation), 'applied')

    def test_operations_and_authorizer_changes_share_the_real_queue(self):
        program = self.fixture.file
        with patch.object(a, 'PROGRAM', program):
            adoption = self.fixture.plan()
            self.queued(adoption)
            original = program.read_bytes()
            replacement = b'another program\n'
            (self.fixture.package / 'source' / 'replacement').write_bytes(replacement)
            interrupted = self.fixture.plan(files=[
                dict(path=str(program), before=a.live(program), after=[a.sha(replacement), 0o755, 0, 0],
                     source='replacement')])
            place = a.place

            def lose_process(*args, **kwargs):
                place(*args, **kwargs)
                raise Interrupted

            with patch.object(a, 'place', side_effect=lose_process), self.assertRaises(Interrupted):
                a.run(interrupted)
            self.assertEqual(program.read_bytes(), replacement)
            operation = self.sudo_plan()
            sent = len(self.fixture.sent)
            waiting = json.loads(a.queued_run(operation))
            self.assertEqual((waiting['state'], waiting['position'], waiting['next_event']),
                             ('waiting', 2, 'reconcile_the_exact_attempt'))
            for action in (lambda: a.run(operation), lambda: a.apply(operation, {'expires_at': a.time.time() + 60})):
                with self.assertRaisesRegex(a.QueueBlocked, 'queue_waiting_for_turn'):
                    action()
            self.assertEqual(len(self.fixture.sent), sent)
            self.assertFalse((a.STATE / operation / 'attempt.json').exists())
            self.assertEqual(a.queued_followup('rollback', interrupted), 'rolled_back')
            self.assertEqual(program.read_bytes(), original)
            self.assertEqual(self.job(waiting['id'])['position'], 1)

            self.fixture.answer = None
            request = a.ask(operation)
            self.fixture.answer = 'approved'
            for approved in (False, True):
                if approved:
                    self.fixture.push(request)
                reply = json.loads(a.queued_followup('rollback', adoption))
                self.assertEqual((reply['state'], reply['position']), ('waiting', 2))
                self.assertFalse((a.STATE / adoption / 'rollback-started').exists())
                self.assertEqual(program.read_bytes(), original)
            self.assertEqual(a.apply(operation, request), 'applied')
            with self.assertRaisesRegex(a.AdministrativeQueueRefused, 'operation_in_use'):
                a.queued_followup('rollback', adoption)
            self.assertEqual(a.queued_followup('rollback', operation), 'rolled_back')
            self.assertEqual(a.queued_followup('rollback', adoption), 'rolled_back')
            with a.deployment_queue() as queue:
                self.assertEqual(queue.active(), [])

    def test_authorizer_changes_wait_for_unreconciled_operations(self):
        unreadable = a.STATE / ('e' * 32)
        unreadable.mkdir()
        (unreadable / 'plan.json').write_text('not JSON')
        previous_program = a.HOUSE / 'previous-program'
        with patch.object(a, 'PROGRAM', self.fixture.file):
            operation = self.sudo_plan()
            self.assertEqual(a.run(operation), 'applied')
            update_body = a.PROTOCOL.encode() + b'\n'
            (self.fixture.package / 'source' / 'update').write_bytes(update_body)
            previous = self.fixture.plan(files=[dict(path=str(previous_program), source='update', before=None,
                                                     after=[a.sha(update_body), 0o600, 0, 0])])
            with patch.object(a, 'PROGRAM', previous_program):
                self.assertEqual(a.run(previous), 'applied')
            update = self.fixture.plan(files=[dict(path=str(a.PROGRAM), source='update', before=a.live(a.PROGRAM),
                                                   after=[a.sha(update_body), 0o755, 0, 0])])
            request = a.ask(update)
            result = a.STATE / operation / 'result.json'
            record = json.loads(result.read_bytes())
            result.unlink()
            for state in ('unknown', 'needs_person', 'reversing'):
                with self.subTest(state=state):
                    if state == 'needs_person':
                        result.write_bytes(a.raw(dict(record, result='needs_person')))
                    if state == 'reversing':
                        result.write_bytes(a.raw(record))
                        with patch.object(a, 'change_sudo_mode', side_effect=Interrupted), self.assertRaises(Interrupted):
                            a.rollback(operation)
                    with self.assertRaisesRegex(ValueError, 'operation_unresolved'):
                        a.apply(update, request)
                    with (patch.object(a, 'PROGRAM', previous_program),
                          self.assertRaisesRegex(ValueError, 'operation_unresolved')):
                        a.rollback(previous)
            self.assertFalse((a.STATE / update / 'attempt.json').exists())
            self.assertFalse((a.STATE / previous / 'rollback-started').exists())
            self.assertEqual(a.rollback(operation), 'rolled_back')
            self.assertEqual(a.apply(update, request), 'applied')
            with patch.object(a, 'PROGRAM', previous_program):
                self.assertEqual(a.rollback(previous), 'rolled_back')

    def test_applied_operation_requires_protocol_in_sealed_program_replacement(self):
        program = self.fixture.file
        source = self.fixture.package / 'source' / 'replacement'

        def replacement(body):
            if body is not None:
                source.write_bytes(body)
            return self.fixture.plan(domain='access', files=[
                dict(path=str(program), before=a.live(program),
                     after=None if body is None else [a.sha(body), 0o755, 0, 0],
                     source=None if body is None else source.name)])

        with patch.object(a, 'PROGRAM', program):
            obsolete = replacement(b'legacy controller\n')
            with patch.object(a, 'require_administrative_turn'):
                request = a.ask(obsolete)
            self.assertEqual(a.run(self.sudo_plan()), 'applied')
            removal = replacement(None)
            package = a.HOUSE / 'homeassistant/packages/example.yaml'
            package.parent.mkdir()
            child = self.fixture.plan(domain='home-assistant', scripts=a.SCRIPTS, script_targets=[str(program)],
                                      files=[dict(path=str(package), before=None, source='tool.sh',
                                                  after=[a.sha(b'new\n'), 0o644, 0, 0])])
            sent = len(self.fixture.sent)
            for plan in (obsolete, removal, child):
                with self.subTest(plan=plan), self.assertRaisesRegex(ValueError, 'operation_in_use'):
                    a.ask(plan)
            self.assertEqual(len(self.fixture.sent), sent)
            with self.assertRaisesRegex(ValueError, 'operation_in_use'):
                a.apply(obsolete, request)
            parent = self.fixture.plan(files=[dict(path=str(a.HOUSE / 'release-marker'), before=None, source='tool.sh',
                                                    after=[a.sha(b'new\n'), 0o600, 0, 0])])
            self.assertEqual(a.run(parent), 'applied')
            release = {'package': a.digest(a.load(child)[1]), 'panels': None}
            until = a.time.time() + 60
            with (patch.object(a, 'release_consent', return_value=(release, request, until)),
                  patch.object(a, 'deployed'), self.assertRaisesRegex(ValueError, 'operation_in_use')):
                a.finish_release(parent, 'package')
            self.assertFalse((a.STATE / obsolete / 'attempt.json').exists())
            self.assertFalse((a.STATE / child / 'attempt.json').exists())
            compatible = a.PROTOCOL.encode() + b'\n'
            update = replacement(compatible)
            source.write_bytes(b'unsealed copy\n')
            self.assertEqual(a.run(update), 'applied')
            self.assertEqual(program.read_bytes(), compatible)


if __name__ == "__main__":
    unittest.main()
