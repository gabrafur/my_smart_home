"""Owner tools that read the Raspberry's own GitHub credentials from the vault when they are needed.

  raspberry-vault-ssh ...  `ssh` for git (core.sshCommand, ssh.variant=ssh). Each connection asks the
                           broker for the SSH key, hands it to a throwaway ssh-agent through a pipe and
                           connects through that agent; the agent ends with the connection, so the key
                           never touches the disk.
  gh ...                   /usr/local/bin/gh in front of /usr/bin/gh: the token comes from the vault into
                           GH_TOKEN of that gh process only. A GH_TOKEN already set is respected.

The broker answers only the owner uid on the admin socket and only for the items root pinned in
broker.json (local_secrets). While the vault is paused or locked, the old files are used if they still
exist (~/.ssh/id_ed25519, gh's hosts.yml); without them the command fails and says to unlock the vault.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ADMIN = '/run/raspberry-vault/admin.sock'
SSH, AGENT, ADD, GH = '/usr/bin/ssh', '/usr/bin/ssh-agent', '/usr/bin/ssh-add', '/usr/bin/gh'
SSH_SECRET, GH_SECRET = 'github-ssh', 'github-pat'
SSH_FALLBACK = Path.home() / '.ssh' / 'id_ed25519'


def fetch(name, path=None):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.settimeout(60)
        sock.connect(path or ADMIN)
        sock.sendall(json.dumps({'verb': 'local_secret', 'name': name}).encode() + b'\n')
        reply = json.loads(sock.makefile('rb').readline(1 << 20) or b'{}')
    if not reply.get('ok'):
        raise LookupError(reply.get('error') or 'no_reply')
    return reply['result']['secret']


def reason_of(exc):
    return str(exc) if isinstance(exc, LookupError) else 'broker_unreachable'


def note(tool, text):
    sys.stderr.write('%s: %s\n' % (tool, text))


def runtime_dir():
    candidate = os.environ.get('XDG_RUNTIME_DIR') or '/run/user/%d' % os.getuid()
    return candidate if os.path.isdir(candidate) and os.access(candidate, os.W_OK) else None


def ssh(argv):
    try:
        key = fetch(SSH_SECRET)
    except (OSError, ValueError, LookupError, KeyError) as exc:
        if SSH_FALLBACK.exists():
            note('raspberry-vault-ssh', 'cofre indisponível (%s); usando o arquivo antigo da chave' % reason_of(exc))
            os.execv(SSH, [SSH, '-i', str(SSH_FALLBACK), '-o', 'IdentitiesOnly=yes', *argv])
        note('raspberry-vault-ssh', 'cofre indisponível (%s): destrave o cofre e tente de novo' % reason_of(exc))
        return 255
    work = tempfile.mkdtemp(prefix='rv-ssh-', dir=runtime_dir())
    agent_sock = os.path.join(work, 'agent.sock')
    agent = subprocess.Popen([AGENT, '-D', '-a', agent_sock], stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(200):
            if os.path.exists(agent_sock):
                break
            time.sleep(0.025)
        env = dict(os.environ, SSH_AUTH_SOCK=agent_sock)
        added = subprocess.run([ADD, '-q', '-'], input=key.strip() + '\n', text=True, env=env,
                               capture_output=True, timeout=30)
        key = None
        listed = subprocess.run([ADD, '-L'], env=env, capture_output=True, text=True, timeout=30).stdout.split('\n')
        if added.returncode != 0 or not listed[0].strip():
            note('raspberry-vault-ssh', 'o ssh-agent recusou a chave guardada no cofre')
            return 255
        public = os.path.join(work, 'key.pub')
        Path(public).write_text(listed[0].strip() + '\n')
        return subprocess.call([SSH, '-o', 'IdentityAgent=' + agent_sock, '-o', 'IdentitiesOnly=yes',
                                '-i', public, *argv])
    finally:
        agent.terminate()
        try:
            agent.wait(timeout=10)
        except subprocess.TimeoutExpired:
            agent.kill()
        shutil.rmtree(work, ignore_errors=True)


def gh(argv):
    env = dict(os.environ)
    if not env.get('GH_TOKEN'):
        try:
            env['GH_TOKEN'] = fetch(GH_SECRET).strip()
        except (OSError, ValueError, LookupError, KeyError) as exc:
            note('gh (cofre)', 'cofre indisponível (%s); usando a configuração local do gh' % reason_of(exc))
    os.execve(GH, ['gh', *argv], env)


def main(argv):
    tools = {'ssh': ssh, 'gh': gh}
    if not argv or argv[0] not in tools:
        print(__doc__)
        return 2
    return tools[argv[0]](argv[1:])


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
