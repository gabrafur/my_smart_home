"""Executed inside Ubuntu on Windows. No reviewer keys or SSH configuration changes."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile

def main():
    os.umask(0o077)
    if os.getuid() != 0 or 'microsoft' not in os.uname().release.lower():
        sys.exit('Use o Ubuntu do PC.')
    if not os.access('/usr/local/lib/nr-review/pc-v2/run', os.X_OK):
        sys.exit('Controlador pc-v2 ausente.')
    target = Path('/usr/local/lib/nr-review-link')
    target.mkdir(mode=0o700, exist_ok=True)
    for item in [target, *target.parents]:
        if item.is_symlink() or item.stat().st_uid or item.stat().st_mode & 0o022:
            sys.exit('Diretório do canal inseguro.')
    link = target / 'link.py'
    if link.is_symlink() or (link.exists() and (link.stat().st_uid or link.stat().st_mode & 0o022 or link.read_bytes() != PAYLOAD)):
        sys.exit('Versão existente divergente. Nada foi substituído.')
    if hashlib.sha256(PAYLOAD).hexdigest() != PIN:
        sys.exit('Arquivo divergente.')
    remote = subprocess.run(['/mnt/c/Windows/System32/OpenSSH/ssh.exe', '-T', '-o', 'BatchMode=yes',
        '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes', '-o','ConnectTimeout=8',
        'raspberry-codex', 'sha256sum .local/lib/nr-review-link/link.py'],
        cwd='/mnt/c/Windows/System32', stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, timeout=20)
    if remote.returncode or remote.stdout.split()[:1] != [PIN.encode()]:
        sys.exit('SSH ou versão no Raspberry incompatível. Nenhum acesso instalado.')
    if not link.exists():
        fd, tmp = tempfile.mkstemp(dir=target)
        try:
            with os.fdopen(fd, 'wb') as stream:
                stream.write(PAYLOAD)
                stream.flush()
                os.fsync(stream.fileno())
            os.link(tmp, link)
        finally:
            os.unlink(tmp)
    print('Canal conferido nos dois lados.')

if __name__ == '__main__':
    main()
