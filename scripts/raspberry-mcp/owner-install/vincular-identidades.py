"""Operator enrollment for the installed personal HA channel and terminal key."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile


def require(ok):
    if not ok:
        raise ValueError('Invalid enrollment')


def identities(owner, public):
    require(isinstance(owner, str) and re.fullmatch('[a-f0-9]{32}', owner))
    line = public.strip()
    require(re.fullmatch(rb'ssh-ed25519 [a-zA-Z0-9+/=]{60,100}( [^\r\n]+)?', line))
    allowed = b'owner ' + b' '.join(line.split()[:2]) + b'\n'
    return {'ha': hashlib.sha256(owner.encode()).hexdigest(),
            'terminal': hashlib.sha256(allowed).hexdigest()}


def read(path):
    meta = path.lstat()
    require(stat.S_ISREG(meta.st_mode) and meta.st_uid == meta.st_gid == 0 and
            stat.S_IMODE(meta.st_mode) == 0o600 and meta.st_nlink == 1 and meta.st_size <= 16384)
    return path.read_bytes()


def main():
    require(os.getuid() == os.geteuid() == os.getegid() == 0 and len(sys.argv) == 1)
    folder = Path('/etc/raspberry-nodered-owner')
    meta = folder.lstat()
    require(stat.S_ISDIR(meta.st_mode) and meta.st_uid == meta.st_gid == 0 and
            stat.S_IMODE(meta.st_mode) == 0o700)
    config = json.loads(read(folder / 'mobile.json'))
    require(config['mode'] == 'personal')
    pins = identities(config['owner'], read(folder / 'terminal.pub'))
    target = folder / 'identities.json'
    if os.path.lexists(target):
        require(json.loads(read(target)) == pins)
        print('Referências conferidas.')
        return
    fd, name = tempfile.mkstemp(dir=folder)
    try:
        with os.fdopen(fd, 'w') as stream:
            json.dump(pins, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(name, target)
    finally:
        os.unlink(name)
    fd = os.open(folder, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    require(json.loads(read(target)) == pins)
    print('Referências protegidas cadastradas. Nenhuma operação autorizada.')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.exit('Cadastro ausente, incompatível ou divergente. Nenhuma referência substituída.')
