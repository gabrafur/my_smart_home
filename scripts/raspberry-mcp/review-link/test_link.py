import io
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import link

class LinkTest(unittest.TestCase):
    def test_reject_unlisted(self):
        for cmd in (b'apply', b'status --verbose', b'run;id', b'probe ', b'run /tmp/x'):
            with patch.object(link, 'invoke') as invoke, self.assertRaises(ValueError):
                try:
                    link.worker(io.BytesIO(b'a'*32 + b' '+cmd+b'\n'), io.BytesIO())
                finally:
                    invoke.assert_not_called()

    def test_dispatch_boundaries(self):
        with patch('subprocess.Popen') as spawn:
            for cmd in link.COMMANDS:
                link.invoke(cmd)
                args = spawn.call_args
                self.assertEqual(args.args[0][-2:], [link.CONTROLLER, cmd])
                self.assertEqual(args.kwargs['stdin'], subprocess.DEVNULL)
                self.assertFalse(args.kwargs.get('shell',False))
            with self.assertRaises(ValueError):
                link.invoke('approve')

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.folder = self.home/'.local/state/nr-review-link'
        self.cmd = ['/usr/bin/python3','-ISB',str(Path(link.__file__).resolve())]

    def start(self):
        p = subprocess.Popen(self.cmd+['serve'],env={'HOME':str(self.home)}, stdin=subprocess.PIPE,
                             stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
        def stop():
            if p.poll() is None:
                p.terminate()
            p.wait(timeout=3)
            p.stdin.close()
            p.stdout.close()
        self.addCleanup(stop)
        for _ in range(100):
            if (self.folder/'control.sock').exists():
                break
            time.sleep(.01)
        self.assertEqual((self.folder/'control.sock').stat().st_mode & 0o777, 0o600)
        return p

    def local(self, action):
        return subprocess.Popen(self.cmd+[action],env={'HOME':str(self.home)},
                                stdout=subprocess.PIPE,stderr=subprocess.PIPE)

    def answer(self, p, line):
        token, action = line.split()
        with patch.object(link, 'invoke', lambda op: subprocess.Popen(
            ['/usr/bin/python3','-ISB','-c','print("fixture")'],stdout=subprocess.PIPE)):
            link.worker(io.BytesIO(line),p.stdin)

    def test_transport(self):
        p = self.start()
        for cmd in link.COMMANDS:
            client = self.local(cmd)
            line = p.stdout.readline()
            self.assertEqual(line.split()[1],cmd.encode())
            if cmd == 'run':
                other = self.local('run')
                other.communicate(timeout=3)
                self.assertEqual(other.returncode,75)
            self.answer(p,line)
            self.assertEqual(client.communicate(timeout=3)[0], b'fixture\n')
            self.assertEqual(client.returncode,0)
        self.assertFalse((self.folder/'pending').exists())

    def test_pending_survives_broken_channel(self):
        p = self.start()
        client = self.local('run')
        p.stdout.readline()
        p.stdin.write(b'0'*32+b' END 0\n')
        p.stdin.flush()
        client.communicate(timeout=3)
        self.assertNotEqual(client.returncode,0)
        p.wait(timeout=3)
        p = self.start()
        for cmd in ['run','reconcile','run']:
            client = self.local(cmd)
            if cmd == 'reconcile':
                self.answer(p,p.stdout.readline())
            client.communicate(timeout=3)
            self.assertEqual(client.returncode,0 if cmd == 'reconcile' else 75)

    def test_launcher(self):
        import ast
        import base64
        import hashlib
        import re
        import zlib
        launcher = self.home/'client.cmd'
        here = Path(link.__file__).parent
        subprocess.run([sys.executable, '-ISB', str(here/'build.py'), str(launcher)],check=True)
        script = launcher.read_text('ascii')
        self.assertLess(max(map(len,script.splitlines())),7900)
        self.assertIn('raspberry-codex ".local/bin/nr-review status"', script)
        encoded = re.search(r"b64decode\('([A-Za-z0-9+/=]+)'\)", script)[1]
        code = zlib.decompress(base64.b64decode(encoded,validate=True))
        parsed = ast.parse(code)
        pin, payload = (ast.literal_eval(a.value) for a in parsed.body[:2])
        self.assertEqual(payload, (here/'link.py').read_bytes())
        self.assertEqual(hashlib.sha256(payload).hexdigest(),pin)
        self.assertIn(b'BatchMode=yes',code)
        self.assertIn(b'StrictHostKeyChecking=yes',code)

    def test_no_retry_on_nonzero(self):
        p = self.start()
        client = self.local('run')
        tag,cmd = p.stdout.readline().split()
        self.assertEqual(cmd,b'run')
        p.stdin.write(tag+b' END 124\n')
        p.stdin.flush()
        client.communicate(timeout=3)
        self.assertEqual(client.returncode,124)
        blocked = self.local('run')
        blocked.communicate(timeout=3)
        self.assertEqual(blocked.returncode,75)

    def test_deferred_before_opening(self):
        import base64
        import hashlib
        import json
        p = self.start()
        for exact in (True, False):
            client = self.local('run')
            tag, cmd = p.stdout.readline().split()
            self.assertEqual(cmd, b'run')
            digest = hashlib.sha256(tag).hexdigest()
            row = {'stage': 'ready', 'pending_sha256': digest if exact else 'e' * 64}
            frame = b'NR_QUEUE_DEFERRED ' + json.dumps(row).encode() + b'\n'
            p.stdin.write(tag + b' DATA ' + base64.b64encode(frame) + b'\n' + tag + b' END 78\n')
            p.stdin.flush()
            client.communicate(timeout=3)
            self.assertNotEqual(client.returncode, 0)
            marker = 'deferred-' + digest if exact else 'pending'
            self.assertEqual((self.folder / marker).read_bytes(), tag)

    def test_absent(self):
        client = self.local('status')
        client.communicate(timeout=3)
        self.assertEqual(client.returncode,69)

if __name__ == '__main__':
    unittest.main()
