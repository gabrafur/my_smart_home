#!/usr/bin/python3 -ISB
"""Transport for four fixed controller operations. No signing, plan or approval API."""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import select
import socket
import stat
import struct
import subprocess
import sys
import time

COMMANDS = ('status', 'probe', 'reconcile', 'run')
CONTROLLER = '/usr/local/lib/nr-review/pc-v2/run'
SSH = '/mnt/c/Windows/System32/OpenSSH/ssh.exe'
REMOTE = '/usr/bin/python3 -ISB .local/lib/nr-review-link/link.py serve'
ROOT = Path.home() / '.local/state/nr-review-link'
LIMIT = 131072


def check(value):
    if not value:
        raise ValueError('protocolo inválido')


def private(folder):
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = folder.lstat()
    check(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700)


def acquire(folder):
    lock = os.open(folder / 'lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return lock
    except BaseException:
        os.close(lock)
        raise


def invoke(action):
    check(action in COMMANDS)
    # No client arguments, environment, shell, selected profile or stdin.
    limit = '3960s' if action == 'run' else '165s'
    return subprocess.Popen(['/usr/bin/timeout', '-k', '10s', limit, CONTROLLER, action],
                            cwd='/root', stdin=subprocess.DEVNULL, start_new_session=True,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, close_fds=True)


def worker(source, sink):
    while True:
        line = source.readline(80)
        if not line:
            return
        match = re.fullmatch(rb'([a-f0-9]{32}) (status|probe|reconcile|run)\r?\n', line)
        check(match)
        token, command = match.groups()
        broken = False
        total = 0
        with invoke(command.decode('ascii')) as child:
            # Drain even if the SSH client leaves. The controller owns reconciliation.
            for block in iter(lambda: child.stdout.read1(2048), b''):
                total += len(block)
                if broken or total > LIMIT:
                    continue
                try:
                    sink.write(token + b' DATA ' + base64.b64encode(block) + b'\n')
                    sink.flush()
                except OSError:
                    broken = True
            rc = child.wait()
        if broken:
            return
        rc = rc if total <= LIMIT and 0 <= rc <= 255 else 125
        sink.write(token + b' END ' + str(rc).encode() + b'\n')
        sink.flush()


def connect_pc():
    # The Windows OpenSSH client retains the operator's existing alias and pinned host.
    check(os.getuid() == 0 and 'microsoft' in os.uname().release.lower())
    private(Path('/run/nr-review-link'))
    lock = acquire(Path('/run/nr-review-link'))
    try:
        while True:
            with subprocess.Popen([SSH, '-T', '-e', 'none', '-o', 'BatchMode=yes',
                    '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no',
                    '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8',
                    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
                    'raspberry-codex', REMOTE], cwd='/mnt/c/Windows/System32',
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE) as ssh:
                try:
                    worker(ssh.stdout, ssh.stdin)
                except (ValueError, OSError):
                    ssh.terminate()
            # Reconnect transport only. Never retry a command.
            time.sleep(30)
    finally:
        os.close(lock)


def deliver(client, line):
    try:
        client.sendall(line)
    except OSError:
        pass


def relay(listener, client, action, source, sink, pending):
    tag = secrets.token_hex(16).encode()
    if action == 'run':
        try:
            with pending.open('x') as marker:
                marker.write(tag.decode())
                marker.flush()
                os.fsync(marker.fileno())
        except FileExistsError:
            deliver(client, b'RECONCILE\n')
            return
    sink.write(tag + b' ' + action.encode() + b'\n')
    sink.flush()
    total = 0
    deadline = time.monotonic() + (4020 if action == 'run' else 180)
    while True:
        remaining = deadline - time.monotonic()
        check(remaining > 0)
        ready = select.select([source, listener], [], [], remaining)[0]
        check(ready)
        if listener in ready:
            other, _ = listener.accept()
            with other:
                other.settimeout(1)
                try:
                    other.recv(32)
                except OSError:
                    pass
                deliver(other, b'BUSY\n')
        if source not in ready:
            continue
        line = source.readline(4096)
        check(line.startswith(tag + b' ') and line.endswith(b'\n'))
        frame = line[len(tag)+1:].rstrip(b'\r\n')
        if frame.startswith(b'DATA '):
            data = base64.b64decode(frame[5:], validate=True)
            total += len(data)
            check(data and total <= LIMIT)
        else:
            check(re.fullmatch(rb'END [0-9]{1,3}', frame))
            if frame == b'END 0' and action == 'run':
                pending.unlink(missing_ok=True)
        deliver(client, frame + b'\n')
        if frame.startswith(b'END '):
            return


def serve(folder, source, sink):
    private(folder)
    lock = acquire(folder)
    path = folder / 'control.sock'
    try:
        path.unlink(missing_ok=True)
        with socket.socket(socket.AF_UNIX) as listener:
            listener.bind(str(path))
            path.chmod(0o600)
            listener.listen(4)
            while True:
                ready = select.select([source, listener], [], [])[0]
                if source in ready:
                    return
                conn, _ = listener.accept()
                with conn:
                    conn.settimeout(2)
                    peer = struct.unpack('3i', conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
                    if peer[1] != os.getuid():
                        continue
                    try:
                        line = conn.makefile('rb').readline(32)
                    except OSError:
                        continue
                    if line not in [c.encode()+b'\n' for c in COMMANDS]:
                        continue
                    relay(listener, conn, line[:-1].decode(), source, sink, folder / 'pending')
    finally:
        path.unlink(missing_ok=True)
        os.close(lock)


def refused_marker(folder, output, clean_start):
    """An exact refusal before assignment, never an interrupted transport."""
    lines = [line for line in output.splitlines() if line.startswith(b'NR_QUEUE_DEFERRED ')]
    check(len(lines) == 1)
    record = json.loads(lines[0].split(b' ', 1)[1])
    check(record['stage'] in ('export', 'ready'))
    expected = record['pending_sha256']
    check(re.fullmatch('[a-f0-9]{64}', expected))
    path = folder / 'pending'
    st = path.lstat()
    check(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and st.st_nlink == 1 and
          st.st_size == 32 and clean_start)
    check(hashlib.sha256(path.read_bytes()).hexdigest() == expected)
    target = folder / ('deferred-' + expected)
    check(not os.path.lexists(target) and path.lstat() == st)
    path.rename(target)
    print('Sem abertura de rodada. Retome pelo mesmo ID após o evento indicado.', file=sys.stderr)


def request(folder, action):
    check(action in COMMANDS)
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(4030)
        try:
            client.connect(str(folder / 'control.sock'))
        except (FileNotFoundError, ConnectionRefusedError):
            print('PC desconectado. Nenhum pedido enviado.', file=sys.stderr)
            return 69
        clean_start = not os.path.lexists(folder / 'pending')
        log = bytearray()
        client.sendall(action.encode() + b'\n')
        source = client.makefile('rb')
        while True:
            line = source.readline(4096)
            if line in (b'BUSY\n', b'RECONCILE\n'):
                print('Revisão ocupada ou pendente. Consulte status e reconcile antes de prosseguir.', file=sys.stderr)
                return 75
            if re.fullmatch(rb'END [0-9]{1,3}\n', line):
                if action == 'run' and line == b'END 78\n':
                    refused_marker(folder, log, clean_start)
                return int(line.split()[1])
            check(line.startswith(b'DATA ') and line.endswith(b'\n'))
            data = base64.b64decode(line[5:-1], validate=True)
            if action == 'run':
                check(len(log) + len(data) <= LIMIT)
                log.extend(data)
            sys.stdout.buffer.write(bytes(b for b in data if b in (9,10) or b >= 32 and b != 127))
            sys.stdout.buffer.flush()


if __name__ == '__main__':
    os.umask(0o077)
    try:
        if sys.argv[1:] == ['serve']:
            serve(ROOT, os.fdopen(0, 'rb', buffering=0), sys.stdout.buffer)
        elif sys.argv[1:] == ['pc']:
            connect_pc()
        elif len(sys.argv) == 2 and sys.argv[1] in COMMANDS:
            sys.exit(request(ROOT, sys.argv[1]))
        else:
            sys.exit('Uso: nr-review status | probe | reconcile | run')
    except (OSError, ValueError):
        sys.exit('Canal interrompido. Reconcilie antes de iniciar outra revisão.')
