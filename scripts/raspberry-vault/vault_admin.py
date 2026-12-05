"""Owner terminal commands for the Raspberry vault broker.

  raspberry-vault status   show lock state and expiry
  raspberry-vault unlock   ask for the master password (never echoed, never stored); the vault then
                           stays unlocked, also after restarts, until paused or locked
  raspberry-vault pause    lock now; Home Assistant or `resume` unlock again without the master password
  raspberry-vault resume   undo a pause
  raspberry-vault lock     full lock: erase the kept session; only `unlock` opens the vault again
  raspberry-vault login    one-time Bitwarden login of the broker account (interactive bw login)
  raspberry-vault logout   remove the broker login from the Raspberry
  raspberry-vault import-ssh-key NAME [FOLDER] < private_key
                           store an existing SSH private key as a new SSH key item (replies with the
                           public key and fingerprint only)
  raspberry-vault import-token NAME USERNAME URI [FOLDER]
                           store an existing token (PAT) as a new login item; the token is read from
                           standard input or asked without echo
"""
import getpass
import json
import os
import socket
import subprocess
import sys

ADMIN = '/run/raspberry-vault/admin.sock'
BW = '/usr/local/lib/raspberry-vault/bin/bw'
APPDATA = '/var/lib/raspberry-vault/bw'
ACCOUNT = 'raspberry-vault'


def admin(request):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.settimeout(180)
        sock.connect(ADMIN)
        sock.sendall(json.dumps(request).encode() + b'\n')
        data = b''
        while not data.endswith(b'\n'):
            chunk = sock.recv(65536)
            if not chunk:
                break
            data += chunk
    return json.loads(data)


def as_account(args):
    env = ['BITWARDENCLI_APPDATA_DIR=' + APPDATA, 'HOME=' + APPDATA]
    return subprocess.call(['sudo', '-u', ACCOUNT, 'env', '-i', 'PATH=/usr/bin:/bin', *env, BW, *args])


def main():
    verb = sys.argv[1] if len(sys.argv) > 1 else 'status'
    if verb == 'unlock':
        password = getpass.getpass('Senha mestra do Bitwarden: ')
        reply = admin({'verb': 'unlock', 'password': password})
        password = None
    elif verb in ('status', 'lock'):
        reply = admin({'verb': verb})
    elif verb in ('pause', 'resume'):
        reply = admin({'verb': verb, 'by': 'owner'})
    elif verb == 'import-ssh-key' and len(sys.argv) in (3, 4):
        if sys.stdin.isatty():
            print('Passe a chave pela entrada padrão, por exemplo: < ~/.ssh/id_ed25519', file=sys.stderr)
            return 2
        secret = sys.stdin.read(16385)
        reply = admin({'verb': 'import_secret', 'kind': 'ssh_private_key', 'name': sys.argv[2],
                       'folder': sys.argv[3] if len(sys.argv) == 4 else None, 'secret': secret})
        secret = None
    elif verb == 'import-token' and len(sys.argv) in (5, 6):
        secret = getpass.getpass('Token: ') if sys.stdin.isatty() else sys.stdin.read(16385)
        reply = admin({'verb': 'import_secret', 'kind': 'token', 'name': sys.argv[2], 'username': sys.argv[3],
                       'uri': sys.argv[4], 'folder': sys.argv[5] if len(sys.argv) == 6 else None, 'secret': secret})
        secret = None
    elif verb == 'login':
        print('Login único do broker. O Bitwarden pode pedir verificação de novo dispositivo.')
        code = as_account(['login'])
        if code == 0:
            as_account(['lock'])
            print('Login concluído. Agora rode: raspberry-vault unlock')
        return code
    elif verb == 'logout':
        admin({'verb': 'lock'})
        return as_account(['logout'])
    else:
        print(__doc__)
        return 2
    print(json.dumps(reply, ensure_ascii=False, indent=1))
    return 0 if reply.get('ok') else 1


if __name__ == '__main__':
    sys.exit(main())
