"""Owner administration of the vault's Claude edge. Run as root: `sudo raspberry-vault-edge ...`.

  configure <https-url>   store the public Funnel URL of the vault edge (https://HOST.ts.net/cofre)
  set-owner               choose the passphrase of the vault connector (not the household one);
                          prints the authenticator secret once, revokes every token and restarts
                          the edge if it is running
  revoke-all              forget every Claude client and token, then restart the edge if it was running

Secrets are read from a TTY or generated here and shown only on this terminal, never taken from
arguments, the environment, the chat or Git.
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

STATE = Path('/var/lib/raspberry-vault-edge')
ACCOUNT = 'raspberry-vault-edge'
UNIT = 'raspberry-vault-edge.service'
SYSTEMCTL = '/usr/bin/systemctl'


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
    if re.fullmatch(r'https://[a-z0-9.-]+\.ts\.net(/[a-z]+)?', url) is None:
        raise SystemExit('public_url_must_be_a_ts_net_https_origin')
    write(STATE / 'config.json', {'public_base_url': url})
    print('configured')


def drop_tokens():
    store = STATE / 'state' / 'store.json'
    if store.exists():
        store.unlink()


def set_owner():
    if not sys.stdin.isatty():
        raise SystemExit('interactive_terminal_required')
    passphrase = getpass.getpass('Senha do conector do cofre (min. 16 caracteres): ')
    if len(passphrase) < 16 or passphrase != getpass.getpass('Repita: '):
        raise SystemExit('passphrase_too_short_or_different')
    salt = secrets.token_bytes(16)
    secret = base64.b32encode(secrets.token_bytes(20)).decode()
    digest = hashlib.scrypt(passphrase.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
    passphrase = None
    write(STATE / 'owner.json', {'salt': salt.hex(), 'hash': digest.hex(), 'totp': secret})
    drop_tokens()  # A new secret must not keep tokens issued under the old one.
    subprocess.run([SYSTEMCTL, 'try-restart', UNIT], check=True)
    print('Adicione ao app autenticador (mostrado uma vez):')
    print('otpauth://totp/Raspberry%20cofre?secret=' + secret + '&issuer=' + quote('Raspberry cofre'))
    print('Chave manual:', secret)


def revoke_all():
    was_active = subprocess.run([SYSTEMCTL, 'is-active', '--quiet', UNIT]).returncode == 0
    subprocess.run([SYSTEMCTL, 'stop', UNIT], check=True)
    drop_tokens()
    if was_active:
        subprocess.run([SYSTEMCTL, 'start', UNIT], check=True)
    print('revoked' + ('' if was_active else ' (edge was stopped and stays stopped)'))


if __name__ == '__main__':
    if os.geteuid() != 0:
        raise SystemExit('root_required: sudo raspberry-vault-edge ...')
    action = sys.argv[1:2]
    if action == ['configure'] and len(sys.argv) == 3:
        configure(sys.argv[2])
    elif action == ['set-owner'] and len(sys.argv) == 2:
        set_owner()
    elif action == ['revoke-all'] and len(sys.argv) == 2:
        revoke_all()
    else:
        raise SystemExit(__doc__)
