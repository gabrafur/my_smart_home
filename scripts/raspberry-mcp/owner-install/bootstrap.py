# Invoked with isolated Python, no site imports, no inherited module path.
import hashlib, os, pathlib, subprocess, sys, tempfile, zipfile, stat
_, _, path, expected, role, action = sys.argv
os.umask(0o077)
fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
if not stat.S_ISREG(os.fstat(fd).st_mode):
    sys.exit('Arquivo irregular')
with os.fdopen(fd, 'rb') as stream:
    data = stream.read(1048577)
if len(data) > 1048576 or hashlib.sha256(data).hexdigest() != expected:
    sys.exit('Pacote divergente')
with tempfile.TemporaryDirectory(dir='/var/tmp') as folder:
    target = pathlib.Path(folder) / 'package.pyz'
    target.write_bytes(data)
    if role == 'test':
        if os.geteuid() == 0:
            sys.exit('Execute os testes sem sudo')
        with zipfile.ZipFile(target) as package:
            for name in ('delegated-review.mjs', 'delegated-review.test.mjs', 'supervisor.mjs'):
                package.extract(name, folder)
        for args in (['--check', 'supervisor.mjs'], ['delegated-review.test.mjs']):
            subprocess.run(['/usr/bin/node', *args], cwd=folder, check=True,
                           env={'PATH':'/usr/bin:/bin', 'HOME':folder})
        sys.exit(0)
    sys.exit(subprocess.call(['/usr/bin/python3', '-ISB', str(target), role, action]))
