"""git/ssh and gh read the Raspberry's GitHub credentials from a (fake) broker; the key never touches disk."""
import json
import os
import socketserver
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import local_tools  # noqa: E402

TOKEN = 'fake-pat-0123456789'  # PRIVACY_TEST_FIXTURE


class FakeBroker:
    def __init__(self, secrets):
        self.dir = tempfile.mkdtemp(prefix='local-tools-test-')
        self.path = os.path.join(self.dir, 'admin.sock')
        self.asked = []
        broker = self

        class Handler(socketserver.StreamRequestHandler):
            def handle(self):
                request = json.loads(self.rfile.readline())
                broker.asked.append(request)
                name = request.get('name')
                reply = ({'ok': True, 'result': {'secret': secrets[name]}} if name in secrets
                         else {'ok': False, 'error': 'vault_locked'})
                self.wfile.write(json.dumps(reply).encode() + b'\n')

        self.server = socketserver.UnixStreamServer(self.path, Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def keypair():
    work = tempfile.mkdtemp(prefix='local-tools-key-')
    subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'raspberry', '-f', work + '/k'], check=True)
    return Path(work, 'k').read_text(), Path(work, 'k.pub').read_text().split()[1]


class Ssh(unittest.TestCase):
    def setUp(self):
        self.private, self.public = keypair()
        self.work = tempfile.mkdtemp(prefix='local-tools-ssh-')
        self.report = os.path.join(self.work, 'report.json')
        # Stand-in for /usr/bin/ssh: proves the agent holds exactly the vault key, then reports its argv.
        fake = os.path.join(self.work, 'ssh')
        Path(fake).write_text('#!%s\nimport json,os,subprocess,sys\nargs=sys.argv[1:]\n'
                              'sock=[a.split("=",1)[1] for a in args if a.startswith("IdentityAgent=")][0]\n'
                              'pub=open(args[args.index("-i")+1]).read().split()[1]\n'
                              'held=subprocess.run(["ssh-add","-L"],env=dict(os.environ,SSH_AUTH_SOCK=sock),'
                              'capture_output=True,text=True).stdout.split()[1]\n'
                              'json.dump({"args":args,"pub":pub,"held":held,"dir":os.path.dirname(sock)},open(%r,"w"))\n'
                              'sys.exit(7)\n' % (sys.executable, self.report))
        os.chmod(fake, 0o755)
        self.patches = [mock.patch.object(local_tools, 'SSH', fake),
                        mock.patch.object(local_tools, 'SSH_FALLBACK', Path(self.work, 'missing-key'))]
        for patch in self.patches:
            patch.start()

    def tearDown(self):
        for patch in self.patches:
            patch.stop()

    def test_key_reaches_ssh_only_through_a_throwaway_agent(self):
        broker = FakeBroker({'github-ssh': self.private})
        try:
            with mock.patch.object(local_tools, 'ADMIN', broker.path):
                status = local_tools.main(['ssh', '-o', 'Port=443', 'example-remote', 'git-receive-pack x'])
        finally:
            broker.close()
        self.assertEqual(status, 7, 'ssh exit status is passed through')
        report = json.loads(Path(self.report).read_text())
        self.assertEqual((report['pub'], report['held']), (self.public, self.public))
        self.assertEqual(report['args'][-3:], ['Port=443', 'example-remote', 'git-receive-pack x'])
        self.assertIn('IdentitiesOnly=yes', report['args'])
        self.assertFalse(os.path.exists(report['dir']), 'agent socket and public key are removed')
        self.assertEqual(broker.asked, [{'verb': 'local_secret', 'name': 'github-ssh'}])

    def test_locked_vault_without_old_file_fails_and_with_it_falls_back(self):
        broker = FakeBroker({})
        try:
            with mock.patch.object(local_tools, 'ADMIN', broker.path):
                self.assertEqual(local_tools.main(['ssh', 'example-remote']), 255)
                fallback = Path(self.work, 'id_ed25519')
                fallback.write_text(self.private)
                with mock.patch.object(local_tools, 'SSH_FALLBACK', fallback), \
                        mock.patch.object(local_tools.os, 'execv', side_effect=SystemExit('exec')) as execv:
                    with self.assertRaises(SystemExit):
                        local_tools.main(['ssh', 'example-remote'])
                self.assertEqual(execv.call_args[0][1][1:4], ['-i', str(fallback), '-o'])
        finally:
            broker.close()
        self.assertFalse(os.path.exists(self.report), 'ssh never ran without a key')


class Gh(unittest.TestCase):
    def run_gh(self, secrets, env):
        broker = FakeBroker(secrets)
        try:
            with mock.patch.object(local_tools, 'ADMIN', broker.path), mock.patch.dict(os.environ, env, clear=False), \
                    mock.patch.object(local_tools.os, 'execve', side_effect=SystemExit('exec')) as execve:
                if 'GH_TOKEN' not in env:
                    os.environ.pop('GH_TOKEN', None)
                with self.assertRaises(SystemExit):
                    local_tools.main(['gh', 'api', 'user'])
        finally:
            broker.close()
        path, argv, child_env = execve.call_args[0]
        self.assertEqual((path, argv), (local_tools.GH, ['gh', 'api', 'user']))
        return child_env, broker.asked

    def test_token_goes_only_to_the_gh_process(self):
        child_env, asked = self.run_gh({'github-pat': TOKEN + '\n'}, {})
        self.assertEqual(child_env['GH_TOKEN'], TOKEN)
        self.assertNotIn('GH_TOKEN', os.environ)
        self.assertEqual(asked, [{'verb': 'local_secret', 'name': 'github-pat'}])

    def test_existing_token_is_respected_and_locked_vault_falls_back(self):
        child_env, asked = self.run_gh({'github-pat': TOKEN}, {'GH_TOKEN': 'from-caller'})
        self.assertEqual((child_env['GH_TOKEN'], asked), ('from-caller', []))
        child_env, _ = self.run_gh({}, {})
        self.assertNotIn('GH_TOKEN', child_env)


if __name__ == '__main__':
    unittest.main()
