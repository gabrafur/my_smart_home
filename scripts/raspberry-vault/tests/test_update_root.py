"""Synthetic runs of the nightly vault update helper: no download, npm, runuser or real tree is touched."""
import datetime
import hashlib
import importlib.util
import io
import json
import subprocess
import tarfile
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

spec = importlib.util.spec_from_file_location('vault_update', Path(__file__).resolve().parent.parent / 'update-root.py')
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)

NOW = datetime.datetime(2026, 12, 20, tzinfo=datetime.timezone.utc)


def node_index(*releases):
    return [{'version': v, 'date': d, 'files': ['linux-arm64', 'linux-x64']} for v, d in releases]


def cli_doc(**releases):
    return {'versions': {v: {} for v in releases}, 'time': dict(releases, created='2016-01-01T00:00:00Z')}


class Fake(helper.Host):
    """Trees are directories holding a VERSION file; bw answers from the live trees."""

    def __init__(self, node='v22.23.5', cli='2026.11.1', state='unlocked', index=None, doc=None,
                 broken=(), fetch_error=False, insecure=False):
        self.dir = Path(tempfile.mkdtemp(prefix='vault-update-test-'))
        super().__init__(self.dir / 'lib', self.dir / 'state')
        self.root.mkdir()
        for name, version in (('node', node), ('cli', cli)):
            (self.root / name).mkdir()
            (self.root / name / 'VERSION').write_text(version)
        self.state_value, self.broken, self.fetch_error = state, set(broken), fetch_error
        self.index = index if index is not None else node_index(('v22.23.5', '2026-11-01'))
        self.doc = doc if doc is not None else cli_doc(**{'2026.11.1': '2026-11-10T00:00:00Z'})
        self.built = []
        self.insecure = insecure

    def now(self):
        return NOW

    def fetch(self, url, limit=0):
        if self.fetch_error:
            raise OSError('offline')
        return json.dumps(self.index if url == helper.NODE_INDEX else self.doc).encode()

    def node_version(self, tree=None):
        return (Path(tree or self.root / 'node') / 'VERSION').read_text()

    def cli_version(self, tree=None):
        return (Path(tree or self.cli_tree()) / 'VERSION').read_text()

    def cli_secure(self, tree=None):
        return not self.insecure or Path(tree or self.cli_tree()) != self.root / 'cli'

    def bw_state(self, **trees):
        if self.node_version() in self.broken or self.cli_version() in self.broken:
            return None, None
        return self.cli_version(), self.state_value

    def normalize(self, tree):
        pass

    def _build(self, name, version):
        self.built.append((name, version))
        tree = self.root / ('.' + name + '.new')
        tree.mkdir()
        (tree / 'VERSION').write_text(version)
        return tree

    def build_node(self, version):
        return self._build('node', version)

    def build_cli(self, version, node_tree=None):
        return self._build('cli', version)


def run(host):
    out = io.StringIO()
    with redirect_stdout(out):
        status = host and helper.main(host)
    return status, dict(item.split('=', 1) for item in out.getvalue().split())


class CliFloors(unittest.TestCase):
    def test_public_lock_and_installed_semver_floor(self):
        lock = Path(__file__).resolve().parents[1] / 'cli-lock'
        package = json.loads((lock / 'package.json').read_text())
        version = package['dependencies'][helper.CLI_PACKAGE]
        self.assertEqual(package, helper.cli_package(version))
        packages = json.loads((lock / 'package-lock.json').read_text())['packages']
        floor = helper.CLI_DEPENDENCY_FLOORS['semver']
        self.assertGreaterEqual(helper.key(floor), helper.key('7.8.6'))
        self.assertGreaterEqual(helper.key(packages['node_modules/semver']['version']), helper.key(floor))
        with tempfile.TemporaryDirectory() as temp:
            tree = Path(temp)
            host = helper.Host(tree, tree)
            cli = 'node_modules/@bitwarden/cli'
            nested = cli + '/node_modules/semver'
            for installed, expected in [('7.7.3', False), ('7.8.6', True)]:
                entries = {cli: {'version': version}, nested: {'version': installed}}
                for name, info in entries.items():
                    (tree / name).mkdir(parents=True, exist_ok=True)
                    (tree / name / 'package.json').write_text(json.dumps(info))
                (tree / 'package-lock.json').write_text(json.dumps({'packages': entries}))
                self.assertEqual(host.cli_secure(tree), expected)


class Selection(unittest.TestCase):
    def test_node_only_v22_old_enough_and_newer(self):
        index = node_index(('v24.1.0', '2026-11-01'), ('v22.24.0', '2026-12-18'), ('v22.23.9', '2026-12-10'),
                           ('v22.23.5', '2026-11-01'))
        self.assertEqual(helper.select_node(index, 'v22.23.5', NOW), 'v22.23.9')
        self.assertEqual(helper.select_node(index, 'v22.24.1', NOW), 'v22.24.1', 'never downgrades')

    def test_cli_stable_old_enough(self):
        doc = cli_doc(**{'2026.11.1': '2026-11-10T00:00:00Z', '2026.12.0': '2026-12-05T00:00:00Z',
                         '2026.12.1': '2026-12-18T00:00:00Z', '2026.12.2-beta.1': '2026-12-01T00:00:00Z'})
        self.assertEqual(helper.select_cli(doc, '2026.11.1', NOW), '2026.12.0')

    def test_checksum_lookup(self):
        line = 'a' * 64 + '  node-v22.23.9-linux-arm64.tar.xz'
        self.assertEqual(helper.shasum_for(line, 'node-v22.23.9-linux-arm64.tar.xz'), 'a' * 64)
        self.assertIsNone(helper.shasum_for(line, 'node-v22.23.9-linux-x64.tar.xz'))


class NodeArchive(unittest.TestCase):
    def test_verified_xz_archive_extracts_with_worker_path(self):
        # Python can create XZ archives even on a minimal host missing the
        # xz executable required by GNU tar. Exercise the real worker command.
        version = 'v22.23.9'
        stem = f'node-{version}-{helper.NODE_ARCH}'
        data = io.BytesIO()
        payload = b'fixture'
        with tarfile.open(fileobj=data, mode='w:xz', preset=0) as archive:
            entry = tarfile.TarInfo(stem + '/bin/node')
            entry.size = len(payload)
            archive.addfile(entry, io.BytesIO(payload))
        body = data.getvalue()
        digest = hashlib.sha256(body).hexdigest()
        files = {'SHASUMS256.txt': f'{digest}  {stem}.tar.xz\n'.encode(), stem + '.tar.xz': body}
        with tempfile.TemporaryDirectory() as root:
            host = helper.Host(root=root)
            host.fetch = lambda url, *args: files[url.rsplit('/', 1)[-1]]
            host.normalize = lambda tree: None  # ownership requires root
            try:
                tree = host.build_node(version)
            except helper.Stop as error:
                self.fail(f'{error.reason}: check GNU tar and xz-utils in the worker PATH')
            self.assertEqual((tree / 'bin/node').read_bytes(), payload)
            self.assertFalse((Path(root) / 'node').exists())


class Runs(unittest.TestCase):
    def test_current_is_silent_success(self):
        status, out = run(Fake())
        self.assertEqual((status, out['vault'], out['rollback']), (0, 'current', 'not_required'))

    def test_updates_both_and_keeps_previous_trees(self):
        host = Fake(index=node_index(('v22.23.9', '2026-12-01')), doc=cli_doc(**{'2026.12.0': '2026-12-01T00:00:00Z'}))
        status, out = run(host)
        self.assertEqual(status, 0)
        self.assertEqual((out['vault'], out['node_to'], out['cli_to'], out['check']), ('updated', 'v22.23.9', '2026.12.0', 'ok'))
        self.assertEqual((host.root / '.node.prev' / 'VERSION').read_text(), 'v22.23.5')
        self.assertEqual((host.root / 'cli' / 'VERSION').read_text(), '2026.11.1')
        self.assertEqual((host.cli_tree() / 'VERSION').read_text(), '2026.12.0')

    def test_rebuilds_same_version_when_installed_dependencies_are_affected(self):
        host = Fake(insecure=True)
        status, out = run(host)
        self.assertEqual((status, out['vault'], out['cli_from'], out['cli_to']),
                         (0, 'updated', '2026.11.1', '2026.11.1'))
        self.assertTrue(host.cli_secure())
        self.assertEqual(run(host)[1]['vault'], 'current')

    def test_broken_cli_is_rolled_back_and_verified(self):
        host = Fake(doc=cli_doc(**{'2026.12.0': '2026-12-01T00:00:00Z'}), broken={'2026.12.0'})
        status, out = run(host)
        self.assertEqual((status, out['vault'], out['reason'], out['rollback'], out['check']),
                         (70, 'failed', 'cli_check_failed', 'verified', 'failed'))
        self.assertEqual(host.cli_version(), '2026.11.1')
        self.assertFalse((host.root / '.cli.failed').exists())

    def test_candidate_cli_timeout_restores_previous_generation(self):
        host = Fake(doc=cli_doc(**{'2026.12.0': '2026-12-01T00:00:00Z'}))
        baseline = host.bw_state

        def timed_candidate(**trees):
            if host.cli_version() == '2026.12.0':
                raise subprocess.TimeoutExpired('bw status', 1)
            return baseline(**trees)

        host.bw_state = timed_candidate
        status, out = run(host)
        self.assertEqual((status, out['reason'], out['rollback']), (70, 'cli_check_failed', 'verified'))
        self.assertEqual(host.cli_version(), '2026.11.1')

    def test_lost_unlock_counts_as_failure(self):
        host = Fake(index=node_index(('v22.23.9', '2026-12-01')))
        original = host.bw_state
        host.bw_state = lambda **t: (original()[0], 'locked' if host.node_version() == 'v22.23.9' else 'unlocked')
        status, out = run(host)
        self.assertEqual((status, out['reason'], out['rollback']), (70, 'node_check_failed', 'verified'))
        self.assertEqual(host.node_version(), 'v22.23.5')

    def test_offline_index_defers(self):
        status, out = run(Fake(fetch_error=True))
        self.assertEqual((status, out['vault'], out['reason']), (75, 'deferred', 'release_index_unavailable'))

    def test_output_has_only_versions_and_codes(self):
        _, out = run(Fake(doc=cli_doc(**{'2026.12.0': '2026-12-01T00:00:00Z'})))
        for value in out.values():
            self.assertRegex(value, r'^[a-z0-9_.v-]{1,40}$')


if __name__ == '__main__':
    unittest.main()
