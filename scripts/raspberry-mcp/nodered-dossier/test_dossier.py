"""Isolated tests: temporary folders and a stand-in receiver, no root and no house."""
import hashlib, io, json, os, tarfile, tempfile, time, types, unittest
from pathlib import Path

CODE = Path(__file__).with_name('raspberry-nodered-dossier')
NAMES = {'base.json', 'edits.json', 'first.json', 'first.log', 'first.patch'}
sha = lambda b: hashlib.sha256(b).hexdigest()


def archive(files, kind=tarfile.REGTYPE):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode='w:gz') as t:
        for name, data in files:
            info = tarfile.TarInfo(name)
            info.type, info.size = kind, len(data) if kind == tarfile.REGTYPE else 0
            t.addfile(info, io.BytesIO(data))
    return out.getvalue()


class Dossier(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.d = types.ModuleType('dossier')
        exec(compile(CODE.read_bytes(), str(CODE), 'exec'), vars(self.d))
        self.store, self.state, self.profiles, self.link = (root / n for n in ('store', 'state', 'profiles', 'link'))
        for p in (self.store, self.state / 'operations', self.profiles, self.link):
            p.mkdir(parents=True)
        self.d.FLOWS, self.d.JOURNAL = root / 'flows.json', root / 'journal'
        self.d.FLOWS.write_text('"live"')
        self.blocker, self.broken = None, None
        r = types.SimpleNamespace(PROFILES=self.profiles, STATE=self.state, POLICY=root / 'policy.json', FILES=NAMES,
                                  read=lambda p: Path(p).read_bytes(), load=json.loads, digest=lambda o: sha(json.dumps(o).encode()),
                                  qualify=self.qualify)
        co = types.SimpleNamespace(execution_blocker=lambda: self.blocker)
        boot = types.SimpleNamespace(load_verified=lambda pin: {'coordination': types.SimpleNamespace(RootCoordinator=lambda: co)})
        self.c = types.SimpleNamespace(STORE=self.store, LINK=str(self.link), BOOTSTRAP='0' * 64, r=r, sha=sha, active=lambda: 'pin',
                                       present_or_fail=os.path.lexists, read=lambda p: json.loads(Path(p).read_bytes()),
                                       module=lambda p, pin: boot, profile=self.profile)
        self.old, self.new = self.pack('old'), self.pack('new')
        self.d.install(self.c, self.old[0], dict(self.old[1]))
        self.d.point(self.c, self.old[0])

    def pack(self, tag, before='live'):
        files = [(n, (tag + n).encode()) for n in sorted(NAMES)]
        manifest = json.dumps({'files': {n: sha(b) for n, b in files}, 'tag': tag, 'before_sha256': sha(json.dumps(before).encode())}).encode()
        files.append(('manifest.json', manifest))
        return sha(manifest), files

    def qualify(self, key):
        data = (self.profiles / key / 'manifest.json').read_bytes()
        self.d.need(sha(data) == key, 'altered')
        return json.loads(data), None

    def profile(self, key):
        self.d.need(self.selected() == key, 'unselected')
        self.d.need(self.broken != key, 'author_unconfirmed')

    def selected(self):
        return json.loads((self.store / 'selected.json').read_bytes())['profile']

    def select(self, pack, packed=None):
        return self.d.select(self.c, pack[0], 'Claude Code', archive(pack[1]) if packed is None else packed)

    def refuse(self, why, pack=None, packed=None):
        with self.assertRaisesRegex(ValueError, why):
            self.select(pack or self.new, packed)
        self.assertEqual(self.selected(), self.old[0])
        self.assertEqual([p.name for p in self.profiles.iterdir() if p.name.startswith('.')], [])
        self.assertEqual([p.name for p in self.store.iterdir() if p.name.startswith('.')], [])

    def round(self, expires, *files, invalid=False):
        op = self.state / 'operations' / 'op'
        op.mkdir()
        (op / 'plan.json').write_text(json.dumps({'expires_at': expires}))
        for f in files:
            (op / f).write_text('{}')
        (self.store / 'inspected-x').write_text('{"operation":"op"}')
        if invalid:
            (self.store / 'invalidated-x').write_text('{}')

    def test_select_reselect_and_go_back(self):
        self.assertEqual(self.select(self.new), {'selected': self.new[0], 'previous': self.old[0]})
        self.assertEqual(self.selected(), self.new[0])
        self.assertEqual((self.store / 'selected.json').stat().st_mode & 0o777, 0o600)
        self.assertEqual({p.stat().st_mode & 0o777 for p in (self.profiles / self.new[0]).iterdir()}, {0o600})
        self.select(self.new)
        self.select(self.old, b'')
        self.assertEqual(self.selected(), self.old[0])
        self.assertEqual(len((self.d.JOURNAL / 'selections.jsonl').read_text().splitlines()), 2)

    def test_archive_content(self):
        files = self.new[1]
        self.refuse('archive_content', packed=archive(files[1:]))
        self.refuse('archive_content', packed=archive(files + [files[0]]))
        self.refuse('archive_content', packed=archive(files + [('extra', b'x')]))
        self.refuse('archive_content', packed=archive([('../' + n, b) for n, b in files]))
        self.refuse('archive_content', packed=archive(files, tarfile.SYMTYPE))
        self.refuse('archive_key', packed=archive(self.old[1]))
        with self.assertRaises(tarfile.TarError):
            self.select(self.new, b'not an archive')

    def test_damaged_archive_leaves_nothing_behind(self):
        damaged = [(n, b'bad' if n == 'first.log' else b) for n, b in self.new[1]]
        self.refuse('archive_damaged', packed=archive(damaged))
        self.select(self.new)

    def test_unwritable_log_restores_the_selection(self):
        self.d.JOURNAL.write_text('not a folder')
        with self.assertRaises(OSError):
            self.select(self.new)
        self.assertEqual(self.selected(), self.old[0])

    def test_missing_round_record(self):
        (self.store / 'inspected-x').write_text('{"operation":"gone"}')
        self.refuse('round_record_missing')

    def test_installed_dossier_is_never_replaced(self):
        self.d.install(self.c, self.new[0], dict(self.new[1]))
        (self.profiles / self.new[0] / 'first.log').write_text('other')
        self.refuse('installed_differs')
        self.assertEqual((self.profiles / self.new[0] / 'first.log').read_text(), 'other')

    def test_dossier_for_another_flow(self):
        self.refuse('dossier_for_another_flow', self.pack('stale', 'other'))

    def test_failed_round_validation_restores_the_selection(self):
        self.broken = self.new[0]
        self.refuse('author_unconfirmed')

    def test_blocked_or_pending(self):
        self.blocker = 'session'
        self.refuse('execution_blocked')
        self.blocker = None
        (self.link / 'pending').write_text('x')
        self.refuse('round_pending')

    def test_open_round(self):
        self.round(time.time() + 600)
        self.refuse('round_open')

    def test_unfinished_deployment(self):
        self.round(time.time() - 600, 'intent.json')
        self.refuse('deployment_unfinished')

    def test_finished_expired_or_closed_round(self):
        self.round(time.time() + 600, 'intent.json', 'receipt.json')
        self.select(self.new)

    def test_expired_round(self):
        self.round(time.time() - 600)
        self.select(self.new)

    def test_closed_round(self):
        self.round(time.time() + 600, invalid=True)
        self.select(self.new)

    def test_key_format(self):
        with self.assertRaisesRegex(ValueError, 'profile_digest'):
            self.d.select(self.c, '../x', 'Claude Code', b'')


if __name__ == '__main__':
    unittest.main()
