"""Exercise the Docker CLI repin using temporary files and a simulated reader."""

import base64
import fcntl
import io
import json
from pathlib import Path
import shutil
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

import repin_docker
from test_derive import OLD, OLAB, chain


class DockerRepin(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.targets = {name: (self.root / name, mode)
                        for name, (_, mode) in repin_docker.TARGETS.items()}
        self.before = chain()
        for name, (path, mode) in self.targets.items():
            path.write_bytes(self.before[name])
            path.chmod(mode)
        self.docker = self.root / 'docker'
        self.docker.write_bytes(b'new synthetic docker command')
        self.docker.chmod(0o755)
        self.after = chain(docker=repin_docker.digest(self.docker.read_bytes()))
        self.image = json.loads(self.before['reader_policy'])['image']
        self.state = self.root / 'state'
        self.reader_socket = self.root / 'reader.sock'
        derive = self.root / 'derive.py'
        shutil.copyfile(Path(__file__).with_name('derive.py'), derive)
        derive.chmod(0o644)

        original_lstat = Path.lstat

        def lstat(path):
            info = original_lstat(path)
            if path == self.state:
                return SimpleNamespace(st_mode=info.st_mode, st_uid=0, st_gid=0)
            return info

        self.command = mock.Mock(side_effect=self.simulated_command)
        self.enterContext(mock.patch.object(Path, 'lstat', lstat))
        self.enterContext(mock.patch.object(repin_docker.subprocess, 'run',
                                            side_effect=AssertionError('External command in synthetic test')))
        self.enterContext(mock.patch.multiple(
            repin_docker, TARGETS=self.targets, DOCKER=self.docker, STATE=self.state,
            READER_SOCKET=self.reader_socket, LOCKS=(), __file__=str(self.root / 'repin_docker.py'),
            sealed_read=self.read_fixture, safe_parent=self.assert_fixture_path, command=self.command))

        self.observed_container = OLD
        self.reader_observations = []
        reader = self.enterContext(mock.patch.object(repin_docker.socket, 'socket'))
        self.connection = reader.return_value.__enter__.return_value
        self.connection.makefile.side_effect = self.metadata_response

    def assert_fixture_path(self, path):
        self.assertTrue(path.is_relative_to(self.root))

    def read_fixture(self, path, mode, limit=1048576):
        self.assert_fixture_path(path)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), mode)
        body = path.read_bytes()
        self.assertLessEqual(len(body), limit)
        return body

    def simulated_command(self, *args):
        if args == ('/usr/bin/dpkg-query', '-S', str(self.docker)):
            return b'docker-ce-cli: /usr/bin/docker\n'
        if args == ('/usr/bin/dpkg-query', '-W', '-f=${Status}', 'docker-ce-cli'):
            return b'install ok installed'
        if args == ('/usr/bin/dpkg', '-V', 'docker-ce-cli'):
            return b''
        if args[:6] == (str(self.docker), '--host', 'unix:///run/docker.sock', 'inspect', '--type', 'container'):
            self.assertEqual(args[-1], 'nodered')
            return f'{OLD} {self.image} true {OLAB}\n'.encode()
        if args in self.reader_reload_commands():
            return b''
        self.fail(f'Unexpected command {args!r}')

    def metadata_response(self, mode):
        self.assertEqual(mode, 'rb')
        self.connection.connect.assert_called_once_with(str(self.reader_socket))
        request = json.loads(self.connection.sendall.call_args.args[0])
        self.assertEqual(request['operation'], 'observe_fixed_nodered')
        self.reader_observations.append(repin_docker.current_files())
        return io.BytesIO(json.dumps({'nonce': request['nonce'], 'collection_error': None,
                                     'container_id': self.observed_container, 'image': self.image}).encode() + b'\n')

    def reader_reload_commands(self):
        return [('/usr/bin/systemctl', 'daemon-reload'),
                ('/usr/bin/systemctl', 'restart', repin_docker.SERVICE),
                ('/usr/bin/systemctl', 'is-active', repin_docker.SERVICE)]

    def test_updates_the_six_files_and_verifies_the_same_reader_then_retries_without_changes(self):
        self.assertEqual(repin_docker.reconcile(), 'repinned')
        self.assertEqual(repin_docker.current_files(), self.after)
        self.assertEqual(self.reader_observations, [self.after])
        self.assertEqual([call.args for call in self.command.call_args_list[-3:]], self.reader_reload_commands())
        applied, = self.state.glob('change-*/applied.json')
        self.assertEqual(json.loads(self.read_fixture(applied, 0o600))['after'],
                         {name: repin_docker.digest(body) for name, body in self.after.items()})
        self.assertEqual(list(self.state.glob('change-*/pending.json')), [])

        self.command.reset_mock()
        self.assertEqual(repin_docker.reconcile(), 'aligned')
        self.command.assert_not_called()
        self.assertEqual(repin_docker.current_files(), self.after)
        self.assertEqual(self.reader_observations, [self.after])
        self.assertEqual(list(self.state.glob('change-*')), [applied.parent])

    def lock_fixtures(self):
        shared, retired = self.root / 'shared.lock', self.root / 'retired.lock'
        shared.touch(mode=0o600)
        real_fstat = repin_docker.os.fstat

        def fstat(fd):
            info = real_fstat(fd)
            return SimpleNamespace(st_mode=info.st_mode, st_uid=0, st_dev=info.st_dev, st_ino=info.st_ino)

        self.enterContext(mock.patch.object(repin_docker.os, 'fstat', fstat))
        self.enterContext(mock.patch.multiple(repin_docker, LOCKS=(shared, retired),
                                              OPTIONAL_LOCKS=frozenset({retired})))
        return shared, retired

    def test_only_the_retired_attestor_lock_may_be_absent(self):
        self.assertEqual(repin_docker.OPTIONAL_LOCKS, {Path('/run/raspberry-task-peer-attest.lock')})

    def test_repins_when_the_retired_attestor_lock_is_absent(self):
        _, retired = self.lock_fixtures()
        self.assertEqual(repin_docker.reconcile(), 'repinned')
        self.assertFalse(retired.exists())

    def test_a_missing_required_lock_changes_nothing(self):
        shared, _ = self.lock_fixtures()
        shared.unlink()
        with self.assertRaisesRegex(ValueError, '^shared_lock_missing$'):
            repin_docker.reconcile()
        self.assertEqual(repin_docker.current_files(), self.before)
        self.command.assert_not_called()

    def test_a_present_optional_lock_is_still_respected(self):
        _, retired = self.lock_fixtures()
        retired.touch(mode=0o600)
        with retired.open() as holder:
            fcntl.flock(holder, fcntl.LOCK_EX)
            with self.assertRaises(BlockingIOError):
                repin_docker.reconcile()
        self.assertEqual(repin_docker.current_files(), self.before)
        self.command.assert_not_called()

    def test_invalid_reader_metadata_restores_all_six_files_and_records_rollback(self):
        self.observed_container = 'f' * 64
        with self.assertRaisesRegex(ValueError, '^metadata_reader_verification_failed$'):
            repin_docker.reconcile()
        self.assertEqual(self.reader_observations, [self.after])
        self.assertEqual(repin_docker.current_files(), self.before)
        self.assertEqual([call.args for call in self.command.call_args_list if call.args[0] == '/usr/bin/systemctl'],
                         self.reader_reload_commands() * 2)
        rolled_back, = self.state.glob('change-*/rolled_back.json')
        self.assertEqual(list(rolled_back.parent.iterdir()), [rolled_back])

    def test_rollback_accepts_a_journal_larger_than_one_sealed_input(self):
        before = {**self.before, 'reader': self.before['reader'] + b'#' + b'x' * 900000 + b'\n'}
        for name, (target, _) in self.targets.items():
            target.write_bytes(self.after[name])
        pending = self.state / 'change-fixture' / 'pending.json'
        pending.parent.mkdir(parents=True)
        body = json.dumps({
            'before': {name: base64.b64encode(value).decode() for name, value in before.items()},
            'after': {name: repin_docker.digest(value) for name, value in self.after.items()},
        }).encode()
        self.assertGreater(len(body), repin_docker.SEALED_INPUT_MAX_BYTES)
        pending.write_bytes(body)
        pending.chmod(0o600)

        repin_docker.restore_pending(pending)

        self.assertEqual(repin_docker.current_files(), before)
        self.assertTrue(pending.with_name('rolled_back.json').is_file())
