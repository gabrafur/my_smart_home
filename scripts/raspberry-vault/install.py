"""Install, verify or remove the Raspberry vault broker (run as root).

  install.py apply    STAGE NODE_DIGEST CLI_DIGEST
  install.py upgrade  (replace code and units; applies OWNER_POLICY to the config; keeps node, cli, state)
  install.py verify
  install.py edge-enable / edge-disable  (Claude connector: unit plus Tailscale Funnel at 443 /cofre)
  install.py local-secrets NAME=ITEM_ID ...  (pin the vault items git/ssh and gh read; restarts the broker)
  install.py rollback (removes code, units and config; keeps /var/lib/raspberry-vault and accounts)

STAGE holds `node/` (official Node 22 arm64) and `cli/` (npm tree of @bitwarden/cli).
Both trees are copied to a root-owned location and checked against the expected
digests before use. Nothing logs into Bitwarden and the vault tunnel is not started.
"""
import grp
import hashlib
import ipaddress
import json
import os
import pwd
import re
import shutil
import socket
import stat
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path('/usr/local/lib/raspberry-vault')
ETC = Path('/etc/raspberry-vault')
TUNNEL_ETC = Path('/etc/raspberry-vault-tunnel')
STATE = Path('/var/lib/raspberry-vault')
UNITS = Path('/etc/systemd/system')
ADMIN_CMD = Path('/usr/local/bin/raspberry-vault')
UPDATE_HELPER = Path('/usr/local/sbin/smart-home-raspberry-vault-upgrade')  # nightly stage, sudo -n
# Owner git/ssh and gh read their GitHub credentials from the vault (docs/raspberry-mcp/vault.md).
LOCAL_COMMANDS = {Path('/usr/local/bin/raspberry-vault-ssh'): 'ssh', Path('/usr/local/bin/gh'): 'gh'}
LOCAL_SECRET_NAMES = {'github-ssh': 'ssh_private_key', 'github-pat': 'token'}
CODE = ('vault_broker.py', 'bw_cli.py', 'cdp_browser.py', 'mcp_stdio.py', 'vault_admin.py',
        'health-publisher.mjs', 'ha-bridge.mjs', 'local_tools.py', 'vault_edge.py', 'vault_edge_admin.py')
UNIT_FILES = ('raspberry-vault-broker.service', 'raspberry-vault-tunnel.service', 'raspberry-vault-ha-bridge.service',
              'raspberry-vault-edge.service')
BRIDGE_UNIT = UNIT_FILES[2]
# Claude connector (owner rule 05/12/2026: everything also works in Claude). Own account, state, port and
# Funnel port; the OAuth code is the household edge's, installed here as edge_base.py.
EDGE_UNIT = UNIT_FILES[3]
EDGE_ACCOUNT = 'raspberry-vault-edge'
EDGE_STATE = Path('/var/lib/raspberry-vault-edge')
EDGE_BASE = '../raspberry-mcp/remote-edge/edge.py'
EDGE_PORT = 8767
# Claude reaches custom connectors only on port 443, which the household edge serves at /. The vault edge
# gets the /cofre mount plus the OAuth discovery paths with /cofre inserted (RFC 8414/9728); Funnel strips
# each mount and appends the rest to the target path (probed 05/12/2026).
FUNNEL_PATH = '/cofre'
FUNNEL_MOUNTS = ((FUNNEL_PATH, ''),
                 *(('/.well-known/%s%s' % (name, FUNNEL_PATH), '/.well-known/' + name)
                   for name in ('oauth-protected-resource', 'oauth-authorization-server', 'openid-configuration')))
OLD_FUNNEL_PORT = 8443  # first attempt of 05/12/2026; Claude does not connect to other ports
EDGE_ADMIN_CMD = Path('/usr/local/sbin/raspberry-vault-edge')
# Owner decision of 05/12/2026: never lock by time; keep the session across restarts; lock only on request.
OWNER_POLICY = {'idle_lock_seconds': 0, 'max_session_seconds': 0, 'persist_session': True}
OWNER_UID = 1001
BW_WRAPPER = ('#!/bin/sh\n'
              'root=/usr/local/lib/raspberry-vault\n'
              'cli="$root/cli"\n'
              'if [ -L "$root/cli-current" ]; then\n'
              '    cli=$(/usr/bin/readlink -e "$root/cli-current") || exit 1\n'
              'fi\n'
              'exec "$root/node/bin/node" "$cli/node_modules/@bitwarden/cli/build/bw.js" "$@"\n')
ADMIN_WRAPPER = '#!/bin/sh\nexec /usr/bin/python3 -I -S -B /usr/local/lib/raspberry-vault/vault_admin.py "$@"\n'
EDGE_ADMIN_WRAPPER = '#!/bin/sh\nexec /usr/bin/python3 -I -S -B /usr/local/lib/raspberry-vault/vault_edge_admin.py "$@"\n'
LOCAL_WRAPPER = '#!/bin/sh\nexec /usr/bin/python3 -I -S -B /usr/local/lib/raspberry-vault/local_tools.py %s "$@"\n'


def need(cond, code):
    if not cond:
        raise SystemExit('install_refused: ' + code)


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def tree_digest(root):
    h = hashlib.sha256()
    root = Path(root)
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        for name in sorted(filenames) + [d for d in dirnames if (Path(dirpath) / d).is_symlink()]:
            p = Path(dirpath) / name
            rel = str(p.relative_to(root))
            info = p.lstat()
            if stat.S_ISLNK(info.st_mode):
                h.update(('L %s %s\n' % (rel, os.readlink(p))).encode())
            else:
                h.update(('F %s %s %s\n' % (rel, 'x' if info.st_mode & 0o111 else '-', sha(p))).encode())
    return h.hexdigest()


def release_ok():
    release = json.loads((HERE / 'release.json').read_text())
    for name, digest in release['files'].items():
        need(sha(HERE / name) == digest, 'release_hash_mismatch:' + name)
    return release


def run(*args, check=True):
    return subprocess.run(list(args), check=check, capture_output=True, text=True, timeout=120)


def ensure_accounts():
    for group in ('raspberry-vault-client',):
        try:
            grp.getgrnam(group)
        except KeyError:
            run('groupadd', '--system', group)
    for user, home in (('raspberry-vault', str(STATE)), ('raspberry-vault-tunnel', '/nonexistent'),
                       (EDGE_ACCOUNT, '/nonexistent')):
        try:
            pwd.getpwnam(user)
        except KeyError:
            run('useradd', '--system', '--user-group', '--no-create-home', '--home-dir', home,
                '--shell', '/usr/sbin/nologin', user)


def write(path, data, mode=0o644, uid=0, gid=0):
    path = Path(path)
    tmp = path.with_name('.' + path.name + '.new')
    if tmp.exists() or tmp.is_symlink():
        tmp.unlink()
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as out:
        out.write(data if isinstance(data, bytes) else data.encode())
        out.flush()
        os.fsync(out.fileno())
    os.chown(tmp, uid, gid)
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def install_code():
    ROOT.mkdir(mode=0o755, exist_ok=True)
    (ROOT / 'bin').mkdir(mode=0o755, exist_ok=True)
    for name in CODE:
        write(ROOT / name, (HERE / name).read_bytes())
    write(ROOT / 'bin' / 'bw', BW_WRAPPER, 0o755)
    write(ADMIN_CMD, ADMIN_WRAPPER, 0o755)
    write(UPDATE_HELPER, (HERE / 'update-root.py').read_bytes(), 0o755)
    for path, tool in LOCAL_COMMANDS.items():
        write(path, LOCAL_WRAPPER % tool, 0o755)
    write(ROOT / 'edge_base.py', (HERE / EDGE_BASE).read_bytes())
    write(EDGE_ADMIN_CMD, EDGE_ADMIN_WRAPPER, 0o700)
    for unit in UNIT_FILES:
        write(UNITS / unit, (HERE / 'systemd' / unit).read_bytes())


def copy_tree(src, name, expected):
    dest = ROOT / name
    tmp = ROOT / ('.' + name + '.new')
    shutil.rmtree(tmp, ignore_errors=True)
    shutil.copytree(src, tmp, symlinks=True)
    for dirpath, dirnames, filenames in os.walk(tmp):
        for entry in dirnames + filenames:
            p = Path(dirpath) / entry
            os.lchown(p, 0, 0)
            if not p.is_symlink():
                os.chmod(p, 0o755 if p.is_dir() or os.stat(p).st_mode & 0o111 else 0o644)
    os.chown(tmp, 0, 0)
    os.chmod(tmp, 0o755)
    got = tree_digest(tmp)
    if got != expected:
        shutil.rmtree(tmp, ignore_errors=True)
        need(False, 'tree_digest_mismatch:%s:%s' % (name, got))
    if dest.exists():
        shutil.rmtree(dest)
    os.replace(tmp, dest)


def apply(stage, node_digest, cli_digest):
    release_ok()
    need(os.geteuid() == 0, 'root_required')
    need(not (ROOT / 'node').exists(), 'already_installed_use_upgrade')
    ensure_accounts()
    ROOT.mkdir(mode=0o755, exist_ok=True)
    copy_tree(Path(stage) / 'node', 'node', node_digest)
    copy_tree(Path(stage) / 'cli', 'cli', cli_digest)
    install_code()
    tunnel = pwd.getpwnam('raspberry-vault-tunnel')
    config = {'bw_command': [str(ROOT / 'bin' / 'bw')], 'appdata': str(STATE / 'bw'),
              'ledger': str(STATE / 'ledger.json'), 'runtime_dir': '/run/raspberry-vault',
              'socket_dir': '/run/raspberry-vault', 'chromium': '/usr/bin/chromium',
              'client_uids': [tunnel.pw_uid], 'client_gid': grp.getgrnam('raspberry-vault-client').gr_gid,
              'admin_uids': [0, OWNER_UID], 'browser_idle_seconds': 600, 'browser_max_seconds': 1800,
              'browser_max_sessions': 2, **OWNER_POLICY}
    ETC.mkdir(mode=0o755, exist_ok=True)
    write(ETC / 'broker.json', json.dumps(config, indent=1) + '\n')
    TUNNEL_ETC.mkdir(mode=0o750, exist_ok=True)
    os.chown(TUNNEL_ETC, 0, tunnel.pw_gid)
    vault = pwd.getpwnam('raspberry-vault')
    STATE.mkdir(mode=0o700, exist_ok=True)
    (STATE / 'bw').mkdir(mode=0o700, exist_ok=True)
    for p in (STATE, STATE / 'bw'):
        os.chown(p, vault.pw_uid, vault.pw_gid)
    run('systemd-analyze', 'verify', str(UNITS / UNIT_FILES[0]))
    run('systemctl', 'daemon-reload')
    run('systemctl', 'enable', '--now', UNIT_FILES[0])
    print(json.dumps({'applied': True, 'tunnel_started': False}))


def ensure_edge():
    """Account and state of the Claude edge; the broker admits its uid on the client socket."""
    ensure_accounts()
    account = pwd.getpwnam(EDGE_ACCOUNT)
    for path, uid, mode in ((EDGE_STATE, 0, 0o750), (EDGE_STATE / 'state', account.pw_uid, 0o700)):
        path.mkdir(mode=mode, exist_ok=True)
        need(not path.is_symlink(), 'edge_state_symlink')
        os.chown(path, uid, account.pw_gid)
        os.chmod(path, mode)
    return account.pw_uid


def upgrade():
    release_ok()
    need((ROOT / 'node').exists(), 'not_installed')
    install_code()
    edge_uid = ensure_edge()
    config = json.loads((ETC / 'broker.json').read_text())
    if (any(config.get(k) != v for k, v in OWNER_POLICY.items()) or edge_uid not in config['client_uids']
            or config.get('claude_uids') != [edge_uid]):
        config.update(OWNER_POLICY)
        config['client_uids'] = sorted(set(config['client_uids']) | {edge_uid})
        config['claude_uids'] = [edge_uid]  # the broker labels this peer's locks as Claude's
        write(ETC / 'broker.json', json.dumps(config, indent=1) + '\n')
    for unit in (UNIT_FILES[0], BRIDGE_UNIT, EDGE_UNIT):
        run('systemd-analyze', 'verify', str(UNITS / unit))
    run('systemctl', 'daemon-reload')
    run('systemctl', 'reset-failed', UNIT_FILES[0], check=False)
    run('systemctl', 'restart', UNIT_FILES[0])
    run('systemctl', 'enable', BRIDGE_UNIT)
    run('systemctl', 'restart', BRIDGE_UNIT)
    run('systemctl', 'try-restart', EDGE_UNIT)
    print(json.dumps({'upgraded': True, 'restarted': [UNIT_FILES[0], BRIDGE_UNIT], 'policy': OWNER_POLICY}))


def local_secrets(pairs):
    """Pin, as root, which vault items the owner's git/ssh and gh may read (NAME=ITEM_ID ...)."""
    pinned = {}
    for pair in pairs:
        name, _, item_id = pair.partition('=')
        need(name in LOCAL_SECRET_NAMES, 'unknown_local_secret:' + name)
        need(re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', item_id) is not None,
             'bad_item_id:' + name)
        pinned[name] = {'item_id': item_id, 'kind': LOCAL_SECRET_NAMES[name]}
    need(pinned, 'no_pairs')
    config = json.loads((ETC / 'broker.json').read_text())
    config['local_secrets'] = dict(config.get('local_secrets') or {}, **pinned)
    write(ETC / 'broker.json', json.dumps(config, indent=1) + '\n')
    run('systemctl', 'restart', UNIT_FILES[0])  # the kept session is resumed at start
    print(json.dumps({'local_secrets': sorted(config['local_secrets'])}))


def edge_enable():
    """After the owner ran `sudo raspberry-vault-edge set-owner`: public URL, unit and Funnel 443 /cofre."""
    need((EDGE_STATE / 'owner.json').exists(), 'owner_not_set_run_raspberry_vault_edge_set_owner')
    dns = json.loads(run('tailscale', 'status', '--json').stdout)['Self']['DNSName'].rstrip('.')
    need(re.fullmatch(r'[a-z0-9.-]+\.ts\.net', dns) is not None, 'tailnet_name_unexpected')
    url = 'https://%s%s' % (dns, FUNNEL_PATH)
    account = pwd.getpwnam(EDGE_ACCOUNT)
    write(EDGE_STATE / 'config.json', json.dumps({'public_base_url': url}), 0o440, 0, account.pw_gid)
    run('systemctl', 'enable', EDGE_UNIT)
    run('systemctl', 'restart', EDGE_UNIT)
    run('tailscale', 'funnel', '--https=%d' % OLD_FUNNEL_PORT, 'off', check=False)
    for mount, target in FUNNEL_MOUNTS:
        run('tailscale', 'funnel', '--bg', '--https=443', '--set-path=' + mount,
            'http://127.0.0.1:%d%s' % (EDGE_PORT, target))
    print(json.dumps({'edge': run('systemctl', 'is-active', EDGE_UNIT, check=False).stdout.strip(),
                      'public_url': url + '/mcp'}))


def funnel_off():
    """Removes only the vault mounts; the household edge at / of port 443 stays."""
    run('tailscale', 'funnel', '--https=%d' % OLD_FUNNEL_PORT, 'off', check=False)
    for mount, _ in FUNNEL_MOUNTS:
        run('tailscale', 'funnel', '--https=443', '--set-path=' + mount, 'off', check=False)


def edge_disable():
    funnel_off()
    run('systemctl', 'disable', '--now', EDGE_UNIT, check=False)
    print(json.dumps({'edge': 'disabled', 'funnel_mounts_closed': [m for m, _ in FUNNEL_MOUNTS]}))


def admin_status():
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(60)
        s.connect('/run/raspberry-vault/admin.sock')
        s.sendall(b'{"verb":"status"}\n')
        return json.loads(s.makefile().readline())


def verify():
    out = {'release': bool(release_ok())}
    out['active'] = run('systemctl', 'is-active', UNIT_FILES[0], check=False).stdout.strip()
    out['update_helper_match'] = UPDATE_HELPER.exists() and sha(UPDATE_HELPER) == sha(HERE / 'update-root.py')
    out['local_commands_match'] = all(path.exists() and path.read_text() == LOCAL_WRAPPER % tool
                                      for path, tool in LOCAL_COMMANDS.items())
    out['edge_active'] = run('systemctl', 'is-active', EDGE_UNIT, check=False).stdout.strip()
    out['bridge_active'] = run('systemctl', 'is-active', BRIDGE_UNIT, check=False).stdout.strip()
    config = json.loads((ETC / 'broker.json').read_text())
    out['owner_policy'] = all(config.get(k) == v for k, v in OWNER_POLICY.items())
    out['local_secrets'] = sorted(config.get('local_secrets') or {})
    out['edge_base_match'] = (ROOT / 'edge_base.py').exists() and sha(ROOT / 'edge_base.py') == sha(HERE / EDGE_BASE)
    out['claude_uids'] = config.get('claude_uids')
    for name in CODE:
        out.setdefault('installed_match', True)
        out['installed_match'] &= sha(ROOT / name) == sha(HERE / name)
    for sock, mode in (('broker.sock', 0o660), ('admin.sock', 0o666)):
        info = os.stat('/run/raspberry-vault/' + sock)
        out[sock] = oct(stat.S_IMODE(info.st_mode)) if stat.S_IMODE(info.st_mode) == mode else 'wrong_mode'
    status = admin_status()
    out['admin_status_ok'] = status.get('ok')
    out['bw'] = (status.get('result') or {}).get('bw')
    out['bw_version'] = run('runuser', '-u', 'raspberry-vault', '--', 'env', 'BITWARDENCLI_APPDATA_DIR=' + str(STATE / 'bw'),
                            'HOME=' + str(STATE), str(ROOT / 'bin' / 'bw'), '--version',
                            check=False).stdout.strip()
    deny = next(line.split('=', 1)[1] for line in (HERE / 'systemd' / UNIT_FILES[0]).read_text().splitlines()
                if line.startswith('IPAddressDeny='))
    # Probe the first host of the first RFC 1918 range the unit denies.
    target = next(str(net[1]) for net in map(ipaddress.ip_network, deny.split())
                  if net.version == 4 and net.is_private and not net.is_loopback and not net.is_link_local)
    probe = run('systemd-run', '--wait', '--quiet', '--pipe', '-p', 'User=raspberry-vault',
                '-p', 'IPAddressDeny=' + deny, '/usr/bin/python3', '-I', '-c',
                'import socket,sys\ns=socket.socket();s.settimeout(3)\n'
                'try:\n s.connect((sys.argv[1],80));print("reachable")\n'
                'except OSError:\n print("blocked")', target, check=False)
    out['lan_probe'] = probe.stdout.strip()
    print(json.dumps(out))


def rollback():
    funnel_off()
    for unit in reversed(UNIT_FILES):
        run('systemctl', 'disable', '--now', unit, check=False)
        if (UNITS / unit).exists():
            (UNITS / unit).unlink()
    run('systemctl', 'daemon-reload')
    shutil.rmtree(ROOT, ignore_errors=True)
    shutil.rmtree(ETC, ignore_errors=True)
    for path in (ADMIN_CMD, UPDATE_HELPER, EDGE_ADMIN_CMD, *LOCAL_COMMANDS):
        if path.exists():
            path.unlink()
    print(json.dumps({'rolled_back': True, 'kept': [str(STATE), str(TUNNEL_ETC), 'accounts']}))


if __name__ == '__main__':
    verb = sys.argv[1]
    if verb == 'apply':
        apply(*sys.argv[2:5])
    elif verb == 'upgrade':
        upgrade()
    elif verb == 'verify':
        verify()
    elif verb == 'rollback':
        rollback()
    elif verb == 'edge-enable':
        edge_enable()
    elif verb == 'edge-disable':
        edge_disable()
    elif verb == 'local-secrets':
        local_secrets(sys.argv[2:])
    elif verb == 'digest':
        print(tree_digest(sys.argv[2]))
    else:
        raise SystemExit(__doc__)
