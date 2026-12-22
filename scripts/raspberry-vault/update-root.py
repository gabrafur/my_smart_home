#!/usr/bin/python3 -ISB
"""Root helper of the nightly raspberry-vault stage of atualizacoes_diarias (docs/raspberry-mcp/vault.md).

Installed root-owned at /usr/local/sbin/smart-home-raspberry-vault-upgrade by install.py and called
through `sudo -n` with no arguments by scripts/run-daily-host-update.sh. It updates the two pieces of
the vault broker that come from outside the repository, the private Node 22 runtime and the official
`@bitwarden/cli`:

* only releases published at least MIN_AGE_DAYS ago (a fresh release gets time to be pulled);
* Node: newest v22 of nodejs.org; the tarball must match SHASUMS256.txt of the same release;
* CLI: exact version with reviewed dependency floors, installed with `npm install --ignore-scripts`
  by the unprivileged `nobody` account into a scratch tree;
* CLI activation replaces a symlink atomically. Each request keeps using the generation it
  started with. The original installation and previous generations stay available for rollback;
* every swap keeps the previous tree. After it the helper requires the new version and the same
  `bw status` the broker account saw before (still `unlocked` with the kept session when it was);
  otherwise it puts the previous tree back and checks again.

Nothing restarts: the broker starts `bw` for each request. Output is one line with versions and
static codes only: `vault=<updated|current|deferred|failed> node_from= node_to= cli_from= cli_to=
check=<ok|failed|skipped> rollback=<not_required|verified|unconfirmed> reason=<code>`. Exit 0
updated/current, 75 deferred, 70 failed with nothing changed or a verified rollback, 71 failed with an
unconfirmed rollback.
"""
import datetime
import fcntl
import hashlib
import json
import os
import pwd
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path('/usr/local/lib/raspberry-vault')
STATE = Path('/var/lib/raspberry-vault')
LOCK = '/run/lock/smart-home-raspberry-vault-upgrade.lock'
NODE_INDEX = 'https://nodejs.org/dist/index.json'
NODE_DIST = 'https://nodejs.org/dist/%s/'
NODE_ARCH = 'linux-arm64'
NODE_LINE = 'v22.'
CLI_PACKAGE = '@bitwarden/cli'
CLI_REGISTRY = 'https://registry.npmjs.org/@bitwarden%2fcli'
CLI_DEPENDENCY_FLOORS = {'node-forge': '1.4.4', 'multer': '2.5.0', 'tmp': '0.2.7', 'semver': '7.8.6',
                         'papaparse': '5.7.2', 'parse5': '8.1.1', 'koa': '3.3.1'}
MIN_AGE_DAYS = 7
MAX_DOWNLOAD = 80 * 1024 * 1024
NODE_VERSION = re.compile(r'^v22\.[0-9]{1,3}\.[0-9]{1,3}$')
CLI_VERSION = re.compile(r'^20[0-9]{2}\.[0-9]{1,2}\.[0-9]{1,3}$')


class Stop(Exception):
    def __init__(self, state, reason, status, rollback='not_required'):
        super().__init__(reason)
        self.state, self.reason, self.status, self.rollback = state, reason, status, rollback


def key(version):
    return tuple(int(x) for x in version.lstrip('v').split('.'))


def old_enough(date_text, now, days=MIN_AGE_DAYS):
    try:
        published = datetime.datetime.fromisoformat(date_text.replace('Z', '+00:00'))
    except (AttributeError, ValueError):
        return False
    if published.tzinfo is None:
        published = published.replace(tzinfo=datetime.timezone.utc)
    return now - published >= datetime.timedelta(days=days)


def select_node(index, current, now):
    """Newest v22 release for linux-arm64 that is old enough and newer than the current one."""
    best = current
    for entry in index if isinstance(index, list) else []:
        version = entry.get('version') if isinstance(entry, dict) else None
        if not isinstance(version, str) or not NODE_VERSION.match(version) or NODE_ARCH not in entry.get('files', []):
            continue
        if not old_enough(entry.get('date', '') + 'T00:00:00+00:00', now):
            continue
        if key(version) > key(best):
            best = version
    return best


def select_cli(document, current, now):
    """Newest stable CLI version old enough and newer than the current one."""
    times = document.get('time') if isinstance(document, dict) else None
    best = current
    for version, published in (times or {}).items():
        if not CLI_VERSION.match(version) or version not in (document.get('versions') or {}):
            continue
        if old_enough(published, now) and key(version) > key(best):
            best = version
    return best


def shasum_for(text, filename):
    for line in text.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[1] == filename and re.fullmatch(r'[0-9a-f]{64}', parts[0]):
            return parts[0]
    return None


def cli_package(version):
    return {'name': 'raspberry-vault-cli', 'private': True, 'dependencies': {CLI_PACKAGE: version},
            'overrides': {name: '^' + floor for name, floor in CLI_DEPENDENCY_FLOORS.items()}}


class Host:
    """Every side effect of the helper, so tests can replace them."""

    def __init__(self, root=ROOT, state=STATE):
        self.root, self.state = Path(root), Path(state)

    def run(self, command, env=None, timeout=600):
        return subprocess.run(command, capture_output=True, text=True, timeout=timeout,
                              env=env or {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'})

    def fetch(self, url, limit=MAX_DOWNLOAD):
        with urllib.request.urlopen(url, timeout=60) as response:
            body = response.read(limit + 1)
        if len(body) > limit:
            raise Stop('failed', 'download_too_large', 70)
        return body

    def now(self):
        return datetime.datetime.now(datetime.timezone.utc)

    def node_version(self, tree=None):
        result = self.run([str(Path(tree or self.root / 'node') / 'bin' / 'node'), '--version'], timeout=30)
        version = result.stdout.strip()
        return version if result.returncode == 0 and NODE_VERSION.match(version) else None

    def cli_version(self, tree=None):
        try:
            data = json.loads((Path(tree or self.cli_tree()) / 'node_modules' / '@bitwarden' / 'cli' /
                               'package.json').read_text())
        except (OSError, ValueError):
            return None
        version = data.get('version')
        return version if isinstance(version, str) and CLI_VERSION.match(version) else None

    def cli_tree(self):
        pointer = self.root / 'cli-current'
        return pointer.resolve(strict=True) if pointer.is_symlink() else self.root / 'cli'

    def cli_secure(self, tree=None):
        tree = Path(tree or self.cli_tree())
        try:
            packages = json.loads((tree / 'package-lock.json').read_text())['packages']
            if packages['node_modules/' + CLI_PACKAGE]['version'] != self.cli_version(tree):
                return False
            versions = {name: [] for name in CLI_DEPENDENCY_FLOORS}
            for relative, entry in packages.items():
                _, separator, name = relative.rpartition('node_modules/')
                if separator and name in versions:
                    path = Path(relative)
                    if path.is_absolute() or '..' in path.parts:
                        return False
                    installed = json.loads((tree / path / 'package.json').read_text())['version']
                    if installed != entry['version']:
                        return False
                    versions[name].append(installed)
            return all(all(re.fullmatch(r'\d+\.\d+\.\d+', version) and
                           key(version) >= key(CLI_DEPENDENCY_FLOORS[name]) for version in found)
                       for name, found in versions.items())
        except (AttributeError, KeyError, OSError, TypeError, ValueError):
            return False

    def bw(self, *args, node_tree=None, cli_tree=None):
        node = Path(node_tree or self.root / 'node') / 'bin' / 'node'
        script = Path(cli_tree or self.cli_tree()) / 'node_modules' / '@bitwarden' / 'cli' / 'build' / 'bw.js'
        env = {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8', 'HOME': str(self.state),
               'BITWARDENCLI_APPDATA_DIR': str(self.state / 'bw'), 'BW_NOINTERACTION': 'true'}
        try:
            session = (self.state / 'session.key').read_text().strip()
        except OSError:
            session = ''
        if session:
            env['BW_SESSION'] = session  # environment only: never on a command line
        return self.run(['/usr/sbin/runuser', '-u', 'raspberry-vault', '--', str(node), str(script), *args,
                         '--nointeraction'], env=env, timeout=120)

    def bw_state(self, **trees):
        """(version, status) as the broker account sees it with the kept session, or (None, None)."""
        version = self.bw('--version', **trees)
        status = self.bw('status', '--response', **trees)
        try:
            data = json.loads(status.stdout)['data']
            state = data.get('template', data)['status']
        except (ValueError, KeyError, TypeError):
            state = None
        return (version.stdout.strip() if version.returncode == 0 else None), state

    # --- trees ---------------------------------------------------------------
    def normalize(self, tree):
        for dirpath, dirnames, filenames in os.walk(tree):
            for entry in dirnames + filenames:
                path = Path(dirpath) / entry
                os.lchown(path, 0, 0)
                if not path.is_symlink():
                    os.chmod(path, 0o755 if path.is_dir() or os.stat(path).st_mode & 0o111 else 0o644)
        os.chown(tree, 0, 0)
        os.chmod(tree, 0o755)

    def swap(self, name, new_tree):
        if name == 'cli':
            self.previous_cli = self.cli_tree()
            generation = Path(tempfile.mkdtemp(prefix='cli-release-', dir=self.root))
            os.replace(new_tree, generation)
            self.point_cli(generation)
            return
        live, previous = self.root / name, self.root / ('.' + name + '.prev')
        shutil.rmtree(previous, ignore_errors=True)
        os.rename(live, previous)
        os.rename(new_tree, live)

    def restore(self, name):
        if name == 'cli':
            self.point_cli(self.previous_cli)
            return
        live, previous = self.root / name, self.root / ('.' + name + '.prev')
        failed = self.root / ('.' + name + '.failed')
        shutil.rmtree(failed, ignore_errors=True)
        os.rename(live, failed)
        os.rename(previous, live)
        shutil.rmtree(failed, ignore_errors=True)

    def point_cli(self, tree):
        if tree.parent != self.root or not tree.is_dir():
            raise OSError('cli_generation_invalid')
        with tempfile.TemporaryDirectory(prefix='.cli-link-', dir=self.root) as tmp:
            link = Path(tmp) / 'next'
            link.symlink_to(tree.name)
            os.replace(link, self.root / 'cli-current')

    def build_node(self, version):
        filename = 'node-%s-%s.tar.xz' % (version, NODE_ARCH)
        sums = self.fetch(NODE_DIST % version + 'SHASUMS256.txt', 1024 * 1024).decode()
        expected = shasum_for(sums, filename)
        if not expected:
            raise Stop('failed', 'node_checksum_missing', 70)
        body = self.fetch(NODE_DIST % version + filename)
        if hashlib.sha256(body).hexdigest() != expected:
            raise Stop('failed', 'node_checksum_mismatch', 70)
        target = self.root / '.node.new'
        shutil.rmtree(target, ignore_errors=True)
        target.mkdir(mode=0o755)
        with tempfile.NamedTemporaryFile(dir=self.root, suffix='.tar.xz') as archive:
            archive.write(body)
            archive.flush()
            result = self.run(['/usr/bin/tar', '-xJf', archive.name, '-C', str(target), '--strip-components=1',
                               '--no-same-owner'], timeout=300)
        if result.returncode != 0:
            shutil.rmtree(target, ignore_errors=True)
            raise Stop('failed', 'node_extract_failed', 70)
        self.normalize(target)
        return target

    def build_cli(self, version, node_tree=None):
        node_bin = Path(node_tree or self.root / 'node') / 'bin'
        work = Path(tempfile.mkdtemp(prefix='raspberry-vault-cli-', dir='/var/tmp'))
        try:
            nobody = pwd.getpwnam('nobody')
            (work / 'package.json').write_text(json.dumps(cli_package(version)))
            for path in (work, work / 'package.json'):
                os.chown(path, nobody.pw_uid, nobody.pw_gid)
            env = {'PATH': '%s:/usr/bin:/bin' % node_bin, 'HOME': str(work), 'LC_ALL': 'C',
                   'npm_config_cache': str(work / '.npm-cache'), 'npm_config_update_notifier': 'false'}
            result = self.run(['/usr/sbin/runuser', '-u', 'nobody', '--', str(node_bin / 'npm'), 'install',
                               '--prefix', str(work), '--ignore-scripts', '--no-audit', '--no-fund', '--omit=dev'],
                              env=env, timeout=900)
            if result.returncode != 0:
                raise Stop('failed', 'cli_install_failed', 70)
            target = self.root / '.cli.new'
            shutil.rmtree(target, ignore_errors=True)
            target.mkdir(mode=0o755)
            for name in ('package.json', 'package-lock.json', 'node_modules'):
                source = work / name
                if source.is_dir():
                    shutil.copytree(source, target / name, symlinks=True)
                elif source.exists():
                    shutil.copy2(source, target / name)
            self.normalize(target)
            return target
        finally:
            shutil.rmtree(work, ignore_errors=True)


def update(host, name, current, wanted, build, check, *, rebuild=False):
    """Build, swap, check; on a failed check restore the previous tree and check again."""
    if wanted == current and not rebuild:
        return False
    tree = build(wanted)
    if name == 'cli' and not host.cli_secure(tree):
        raise Stop('failed', 'cli_dependency_floor_unconfirmed', 70)
    try:
        host.swap(name, tree)
    except OSError:
        shutil.rmtree(tree, ignore_errors=True)
        raise Stop('failed', name + '_swap_failed', 70)
    try:
        if check():
            return True
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        host.restore(name)
    except OSError:
        raise Stop('failed', name + '_check_failed', 71, 'unconfirmed')
    try:
        verified = check(restored=True)
    except (OSError, subprocess.SubprocessError):
        verified = False
    raise Stop('failed', name + '_check_failed', 70 if verified else 71,
               'verified' if verified else 'unconfirmed')


def main(host=None):
    host = host or Host()
    fields = {'vault': 'failed', 'node_from': 'unknown', 'node_to': 'unknown', 'cli_from': 'unknown',
              'cli_to': 'unknown', 'check': 'skipped', 'rollback': 'not_required', 'reason': 'none'}
    status = 70
    try:
        if not (host.root / 'node').is_dir() or not (host.root / 'cli').is_dir():
            raise Stop('failed', 'not_installed', 70)
        node_from, cli_from = host.node_version(), host.cli_version()
        bw_from, state_before = host.bw_state()
        if not node_from or not cli_from or not bw_from or state_before not in ('unlocked', 'locked', 'unauthenticated'):
            raise Stop('failed', 'baseline_unavailable', 70)
        fields.update(node_from=node_from, node_to=node_from, cli_from=cli_from, cli_to=cli_from)
        now = host.now()
        try:
            node_to = select_node(json.loads(host.fetch(NODE_INDEX, 8 * 1024 * 1024)), node_from, now)
            cli_to = select_cli(json.loads(host.fetch(CLI_REGISTRY, 32 * 1024 * 1024)), cli_from, now)
        except Stop:
            raise
        except Exception:
            raise Stop('deferred', 'release_index_unavailable', 75)
        fields.update(node_to=node_to, cli_to=cli_to)

        def healthy(kind, new, old):
            def check(restored=False):
                want = old if restored else new
                version, state = host.bw_state()
                if state != state_before or not version:
                    return False
                if kind == 'node':
                    return host.node_version() == want
                return version == want and host.cli_version() == want and (restored or host.cli_secure())
            return check

        changed = update(host, 'node', node_from, node_to, host.build_node, healthy('node', node_to, node_from))
        changed |= update(host, 'cli', cli_from, cli_to, host.build_cli, healthy('cli', cli_to, cli_from),
                          rebuild=not host.cli_secure())
        fields.update(vault='updated' if changed else 'current', check='ok' if changed else 'skipped')
        status = 0
    except Stop as stop:
        fields.update(vault=stop.state, reason=stop.reason, rollback=stop.rollback,
                      check='failed' if stop.reason.endswith('_check_failed') else fields['check'])
        status = stop.status
    except Exception:
        fields.update(reason='unexpected_error')
        status = 70
    print(' '.join('%s=%s' % item for item in fields.items()))
    return status


if __name__ == '__main__':
    if os.geteuid() != 0 or len(sys.argv) != 1:
        print('vault=failed reason=root_without_arguments_required')
        sys.exit(70)
    with open(LOCK, 'w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            print('vault=deferred reason=already_running')
            sys.exit(75)
        sys.exit(main())
