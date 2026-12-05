"""Owner terminal commands for the Raspberry vault broker.

  raspberry-vault status   show lock state and expiry
  raspberry-vault unlock   ask for the master password (never echoed, never stored); the vault then
                           stays unlocked, also after restarts, until paused or locked
  raspberry-vault pause    lock now; Home Assistant or `resume` unlock again without the master password
  raspberry-vault resume   undo a pause
  raspberry-vault lock     full lock: erase the kept session; only `unlock` opens the vault again
  raspberry-vault login    one-time Bitwarden login of the broker account (interactive bw login)
  raspberry-vault logout   remove the broker login from the Raspberry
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
