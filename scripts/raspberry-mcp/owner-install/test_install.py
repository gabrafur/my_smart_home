import io
import json
from types import SimpleNamespace
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile
import build
import stage
import assinar


class Installation(unittest.TestCase):
    def test_signer_validates_the_signed_plan_and_display_fields(self):
        request = dict(operation_id='a' * 32, level='high', binding_sha256='b' * 64,
                       summary={'pt-BR': 'Resumo', 'en': 'Summary'}, issued_at=99, expires_at=101)
        def payload(request):
            return json.dumps(dict(request=request, decision='approved', nonce='c' * 64),
                              ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
        high = dict(request, confirmation='single_v1', domain='access',
                    facts={'pt-BR': 'Escopo', 'en': 'Scope'})
        for valid in (request, high):
            self.assertEqual(assinar.validate_payload(payload(valid), 100), (valid, 'approved'))
        for changes in ({'confirmation': None}, {'level': 'medium'}, {'domain': 'other'},
                        {'facts': {'pt-BR': 'oculto'}}, {'expires_at': 100}, {'extra': True}):
            with self.assertRaises(ValueError):
                assinar.validate_payload(payload(dict(high, **changes)), 100)

    def test_windows_distribution_selection(self):
        with zipfile.ZipFile(io.BytesIO(build.build())) as archive:
            cmd = archive.read('Instalar.cmd').decode('ascii')
        self.assertIn('set "NRDEST="', cmd)
        self.assertEqual(cmd.count('StrictHostKeyChecking=yes "%NRDEST%"'), 3)
        self.assertNotIn(' -l ', cmd)
        steps = [line for line in cmd.splitlines() if '--exec ' in line]
        self.assertEqual(len(steps), 3)
        self.assertTrue(all('-d %NRDIST% --exec' in line for line in steps))
        self.assertIn('if defined NRMULTI set "NRDIST="', cmd)
        self.assertIn("if defined NRDIST goto validate", cmd)
        self.assertLess(cmd.index(":validate\r\n"), cmd.index("set NRDIST |"))
        self.assertLess(cmd.index("set NRDIST |"), cmd.index("-d %NRDIST%"))
        self.assertNotIn('-d "%NRDIST%"', cmd)
        self.assertIn('--list --quiet', cmd)
        self.assertLess(cmd.index('wsl diagnose'), cmd.index('"%SSH%"'))
        self.assertIn('if "%errorlevel%"=="20" goto missing', cmd)
        self.assertIn('if not "%errorlevel%"=="2" goto wslfail', cmd)
        self.assertIn('call :wslstep repair || goto wslfail', cmd)

    def test_missing_account_only(self):
        users = {}
        def create(name):
            uid = 101 + len(users)
            users[name] = SimpleNamespace(pw_name=name, pw_uid=uid, pw_gid=uid, pw_shell='/usr/sbin/nologin')
        def lookup(name):
            return users[name]
        a, b, c = stage.REVIEW_USERS
        create(a)
        create(c)
        with patch.object(stage.pwd, 'getpwnam', lookup), patch('grp.getgrnam', side_effect=KeyError), \
             patch('os.geteuid', return_value=0), patch('os.uname', return_value=SimpleNamespace(release='microsoft-standard-WSL2')), \
             patch('subprocess.run', side_effect=lambda args, **kw: create(args[-1])) as run:
            self.assertEqual(stage.accounts(), [b])
            stage.repair()
            stage.repair()
            run.assert_called_once()
            self.assertEqual(run.call_args.args[0][-2:], ['/usr/sbin/nologin', b])
            users[c].pw_gid = users[a].pw_gid
            del users[b]
            with self.assertRaises(ValueError):
                stage.repair()
            run.assert_called_once()

    def test_orphan_group_and_non_wsl(self):
        with patch.object(stage.pwd, 'getpwnam', side_effect=KeyError), patch('grp.getgrnam'), \
             patch('os.uname', return_value=SimpleNamespace(release='linux')), patch('subprocess.run') as run:
            with self.assertRaises(ValueError):
                stage.accounts()
            with self.assertRaises(ValueError):
                stage.repair()
            run.assert_not_called()

    def test_runtime_lookup_preserves_interactive_input(self):
        import pty
        import hashlib
        launcher = (build.HERE / 'preparar-cadastro.sh').read_text()
        self.assertIn(hashlib.sha256((build.HERE / 'cadastrar-ha.py').read_bytes()).hexdigest(), launcher)
        master, slave = pty.openpty()
        try:
            loops = launcher.split('while IFS= ')[1:]
            self.assertEqual(len(loops), 2)
            for loop in loops:
                header = loop.split('do\n')[0]
                redirect = loop.split('\ndone ')[1].split('<(')[0]
                shell = 'while IFS= ' + header + r'do test -t 0 && test -t 1 || exit 1; exit 0; done ' + redirect + r"<(printf 'path\0'); exit 2"
                subprocess.run(['/bin/bash', '-c', shell], stdin=slave, stdout=slave, check=True, timeout=3)
        finally:
            stage.os.close(master)
            stage.os.close(slave)

    def test_channel_references(self):
        import runpy
        import hashlib
        derive = runpy.run_path(str(build.HERE / 'vincular-identidades.py'))['identities']
        key = b'ssh-ed25519 ' + b'A'*68
        pins = derive('a'*32, key + b' test')
        self.assertEqual(pins['terminal'], hashlib.sha256(b'owner ' + key + b'\n').hexdigest())
        self.assertEqual(pins['ha'], hashlib.sha256(b'a'*32).hexdigest())
        with self.assertRaises(ValueError):
            derive('a'*32, key + b'\n' + key)

    def test_personal_identity(self):
        import runpy
        enroll = runpy.run_path(str(build.HERE / 'cadastrar-ha.py'))
        account = dict(id='a'*32, name='Pessoa')
        for flags in ({}, {'is_owner':True}, {'is_owner':False, 'is_admin':True}):
            self.assertEqual(enroll['personal_account']({**account, **flags}), ('a'*32, 'Pessoa'))
        for bad in ({'id':'invalid'}, {'name':None}, {'name':'linha\nextra'}):
            with self.assertRaises(enroll['EnrollmentError']):
                enroll['personal_account']({**account, **bad})

    def test_personal_confirmation(self):
        import runpy
        enroll = runpy.run_path(str(build.HERE / 'cadastrar-ha.py'))
        main = enroll['main']
        async def identify(token):
            return 'b'*32, 'Pessoa', ['mobile_app_fixture']
        with tempfile.TemporaryDirectory() as tmp, patch.dict(main.__globals__, {'identify':identify, 'DEST':Path(tmp)}), \
             patch('os.geteuid',return_value=0), patch('os.umask'), patch('sys.stdin.isatty',return_value=True), \
             patch('sys.stdout.isatty',return_value=True), patch('sys.argv',['cadastro.py']), \
             patch('getpass.getpass',return_value='fixture'), patch('builtins.print'), \
             patch('builtins.input',side_effect=['1','','1','SALVAR']), patch.dict(main.__globals__, {'save':unittest.mock.Mock()}):
            save = main.__globals__['save']
            with self.assertRaises(enroll['EnrollmentError']):
                main()
            save.assert_not_called()
            main()
            save.assert_called_once()
            self.assertEqual(save.call_args.args[1]['owner'], 'b'*32)
            self.assertEqual(save.call_args.args[1]['service'], 'mobile_app_fixture')

    def test_personal_enrollment(self):
        import runpy
        from types import SimpleNamespace
        enroll = runpy.run_path(str(build.HERE / 'cadastrar-ha.py'))
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / 'owner'
            original = Path.stat
            def local_stat(p, *args, **kwargs):
                meta = original(p, *args, **kwargs)
                if p == folder:
                    return SimpleNamespace(st_uid=0, st_mode=meta.st_mode)
                return meta
            with patch.object(Path, 'stat', local_stat):
                with self.assertRaises(TypeError):
                    enroll['save'](folder, {'invalid':set()})
                self.assertEqual(list(folder.iterdir()), [])
                enroll['save'](folder, {'mode':'personal'})
                with self.assertRaises(FileExistsError):
                    enroll['save'](folder, {'mode':'separate'})
                target = folder / 'mobile.json'
                self.assertEqual(target.stat().st_mode & 0o777, 0o600)
                self.assertEqual(target.read_text(), '{"mode": "personal"}')

    def test_package(self):
        with zipfile.ZipFile(io.BytesIO(build.build())) as archive:
            self.assertIsNone(archive.testzip())
            payload = archive.read('package.pyz')
            self.assertIn(stage.sha(payload).encode(), archive.read('Instalar.cmd'))
            with zipfile.ZipFile(io.BytesIO(payload)) as package:
                self.assertEqual(package.read('supervisor.mjs'), (build.HERE / 'supervisor.mjs').read_bytes())
                self.assertFalse(any('policy.json' in k for k in package.namelist()))
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / 'test.pyz'
                path.write_bytes(payload)
                for digest, reason in [(stage.sha(payload), 'Modo inválido'), ('a'*64, 'Pacote divergente')]:
                    result = subprocess.run(['/usr/bin/python3', '-ISB', str(build.HERE / 'bootstrap.py'),
                        'fixture', str(path), digest, 'invalid', 'check'], capture_output=True)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(reason.encode(), result.stderr)

    @unittest.skipUnless(stage.ADMIN.is_dir(), 'Requires the original Raspberry sources')
    def test_overlay(self):
        original = {k: (stage.ADMIN / k).read_bytes() for k in stage.PINS}
        with zipfile.ZipFile(io.BytesIO(build.package())) as package:
            result = stage.overlay(original, package)
            self.assertIn(b'specific_owner_effect_confirmation_unconfirmed', result['coordination.py'])
            self.assertIn(b'owner_gate', result['gateway.py'])
            original['engine.py'] += b' '
            with self.assertRaisesRegex(ValueError, 'Base mudou'):
                stage.overlay(original, package)

    @unittest.skipUnless(stage.ADMIN.is_dir(), 'Requires the original Raspberry sources')
    def test_backup(self):
        import json
        original = {k: (stage.ADMIN / k).read_bytes() for k in (*stage.PINS, 'native_guard.py', 'bootstrap.py', 'fixed_transport.py')}
        policy = json.dumps({'sources': {k: stage.sha(v) for k,v in original.items()}}).encode()
        unit = b'ExecStart=/usr/bin/python3 /bootstrap.py ' + stage.sha(policy).encode()
        fixture = {**original, 'policy.json':policy, stage.UNIT.name:unit}
        with zipfile.ZipFile(io.BytesIO(build.package())) as package, patch.object(stage, 'protected', side_effect=lambda path:fixture[path.name]):
            files = stage.raspberry(package)
            for name, body in fixture.items():
                self.assertEqual(files['backup/' + name], body)
            fixture['policy.json'] += b' '
            with self.assertRaisesRegex(ValueError, 'Política divergente'):
                stage.raspberry(package)

    def test_transaction(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            files = {'backup/x': b'old', 'candidate/x': b'new'}
            def run(action):
                return stage.stage(root, 'fixture', files, action)
            run('check')
            with patch.object(stage.os, 'fsync', side_effect=OSError):
                with self.assertRaises(OSError):
                    run('install')
            self.assertEqual(list(root.iterdir()), [])
            run('install')
            self.assertEqual(run('install'), 'existing')
            target = root / 'fixture/candidate/x'
            target.write_bytes(b'foreign')
            with self.assertRaises(ValueError):
                run('undo')
            target.write_bytes(b'new')
            run('undo')
            self.assertFalse(target.exists())
            run('install')
            run('undo')
            self.assertEqual([p.read_bytes() for p in root.glob('retirado-*/version/backup/x')], [b'old'] * 2)


if __name__ == '__main__':
    unittest.main()
