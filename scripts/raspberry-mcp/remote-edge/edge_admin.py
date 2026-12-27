"""Owner administration for the OAuth edge. Run as root from the installed copy.

  configure <https-url>   store the public Funnel URL (no trailing slash)
  set-owner               choose the passphrase; prints the authenticator secret once, revokes
                          every token and restarts the edge if it is running
  revoke-all              forget every client and token, then restart the edge
  revoke <identity>       forget only the tokens of "claude" or "duet"; the other one stays connected
  enable-duet             serve the Claude Duet connector at <https-url>/duet/mcp (same read-only tools)
  disable-duet            revoke Claude Duet and stop serving its path
  calls                   last 50 calls: time, identity, tool and HTTP status

Secrets are read from a TTY or generated here and shown only on this terminal. They are
never taken from arguments, the environment, the chat or Git.
"""
import base64
import getpass
import hashlib
import json
import os
import pwd
import re
import secrets
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote

STATE = Path('/var/lib/raspberry-mcp-edge')
ACCOUNT = 'raspberry-mcp-edge'
IDENTITIES = ('claude', 'duet')


def write(path, value, mode=0o440):
    account = pwd.getpwnam(ACCOUNT)
    tmp = path.with_name(path.name + '.new')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, 'w') as out:
        json.dump(value, out)
    os.chown(tmp, 0, account.pw_gid)
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def configure(url):
    if re.fullmatch(r'https://[a-z0-9.-]+\.ts\.net', url) is None:
        raise SystemExit('public_url_must_be_a_ts_net_https_origin')
    path = STATE / 'config.json'
    current = json.loads(path.read_text()) if path.exists() else {}
    write(path, dict(current, public_base_url=url))
    print('configured')


def set_owner():
    if not sys.stdin.isatty():
        raise SystemExit('interactive_terminal_required')
    passphrase = getpass.getpass('Passphrase (min 16 chars): ')
    if len(passphrase) < 16 or passphrase != getpass.getpass('Repeat: '):
        raise SystemExit('passphrase_too_short_or_different')
    salt = secrets.token_bytes(16)
    secret = base64.b32encode(secrets.token_bytes(20)).decode()
    digest = hashlib.scrypt(passphrase.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
    write(STATE / 'owner.json', {'salt': salt.hex(), 'hash': digest.hex(), 'totp': secret})
    store = STATE / 'state' / 'store.json'
    if store.exists():
        store.unlink()  # A new secret must not keep tokens issued under the old one.
    subprocess.run(['/usr/bin/systemctl', 'try-restart', 'raspberry-mcp-edge.service'], check=True)
    print('Add this to your authenticator app (shown once):')
    print('otpauth://totp/Raspberry%20MCP?secret=' + secret + '&issuer=' + quote('Raspberry MCP'))
    print('Manual key:', secret)


def revoke_all():
    # Stop, delete, then start only if it was running: revoking must never switch the edge on,
    # and a live process must not rewrite the store behind the deletion.
    systemctl = '/usr/bin/systemctl'
    was_active = subprocess.run([systemctl, 'is-active', '--quiet', 'raspberry-mcp-edge.service']).returncode == 0
    subprocess.run([systemctl, 'stop', 'raspberry-mcp-edge.service'], check=True)
    store = STATE / 'state' / 'store.json'
    if store.exists():
        store.unlink()
    if was_active:
        subprocess.run([systemctl, 'start', 'raspberry-mcp-edge.service'], check=True)
    print('revoked' + ('' if was_active else ' (edge was stopped and stays stopped)'))


def drop_identity(store, identity):
    """Remove one identity's codes and tokens. Entries without the field predate it and are Claude's."""
    return {key: {name: item for name, item in items.items() if item.get('identity', 'claude') != identity}
            if key in ('codes', 'access', 'refresh', 'consumed') else items for key, items in store.items()}


def while_stopped(change):
    """Run change() with the edge stopped, so a live process cannot rewrite the store; restore its state."""
    systemctl = '/usr/bin/systemctl'
    was_active = subprocess.run([systemctl, 'is-active', '--quiet', 'raspberry-mcp-edge.service']).returncode == 0
    subprocess.run([systemctl, 'stop', 'raspberry-mcp-edge.service'], check=True)
    try:
        change()
    finally:
        if was_active:
            subprocess.run([systemctl, 'start', 'raspberry-mcp-edge.service'], check=True)


def forget(identity):
    path = STATE / 'state' / 'store.json'
    if path.exists():
        info = path.lstat()
        kept = drop_identity(json.loads(path.read_text()), identity)
        write(path, kept, 0o600)
        os.chown(path, info.st_uid, info.st_gid)


def revoke(identity):
    if identity not in IDENTITIES:
        raise SystemExit('unknown_identity')
    while_stopped(lambda: forget(identity))
    print('revoked', identity)


def set_duet(enabled):
    def change():
        if not enabled:
            forget('duet')
        config = json.loads((STATE / 'config.json').read_text())
        write(STATE / 'config.json', dict(config, identities=list(IDENTITIES if enabled else IDENTITIES[:1])))
    while_stopped(change)
    print('duet', 'enabled' if enabled else 'disabled and revoked')


def calls():
    lines = []
    for name in ('calls.jsonl.1', 'calls.jsonl'):
        path = STATE / 'state' / name
        lines += path.read_text().splitlines() if path.exists() else []
    print('\n'.join(lines[-50:]))


if __name__ == '__main__':
    if os.geteuid() != 0:
        raise SystemExit('root_required')
    action = sys.argv[1:2]
    if action == ['configure'] and len(sys.argv) == 3:
        configure(sys.argv[2])
    elif action == ['set-owner'] and len(sys.argv) == 2:
        set_owner()
    elif action == ['revoke-all'] and len(sys.argv) == 2:
        revoke_all()
    elif action == ['revoke'] and len(sys.argv) == 3:
        revoke(sys.argv[2])
    elif action in (['enable-duet'], ['disable-duet']) and len(sys.argv) == 2:
        set_duet(action == ['enable-duet'])
    elif action == ['calls'] and len(sys.argv) == 2:
        calls()
    else:
        raise SystemExit(__doc__)
