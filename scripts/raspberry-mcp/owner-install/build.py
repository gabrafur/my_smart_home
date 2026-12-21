"""Package only reviewed source files. Never include runtime files."""
from base64 import b64encode
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import sys
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parent / 'nodered-admin-candidate'


def archive(files):
    stream = BytesIO()
    with ZipFile(stream, 'w') as out:
        for name, data in files.items():
            out.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    return stream.getvalue()


def package():
    files = {name: (SOURCE / name).read_bytes() for name in (
        'coordination.py', 'gateway.py', 'owner_mobile.py', 'systemd/aprovar-nodered',
        'systemd/raspberry-nodered-owner.conf', 'systemd/raspberry-nodered-owner.socket',
        'systemd/raspberry-nodered-owner@.service')}
    files['cadastrar-ha.py'] = (HERE / 'cadastrar-ha.py').read_bytes()
    files['__main__.py'] = (HERE / 'stage.py').read_bytes()
    files['supervisor.mjs'] = (HERE / 'supervisor.mjs').read_bytes()
    files['delegated-review.mjs'] = (HERE.parent / 'delegated-review.mjs').read_bytes()
    files['delegated-review.test.mjs'] = (HERE.parent / 'delegated-review.test.mjs').read_bytes()
    return archive(files)


def build():
    payload = package()
    code = b64encode((HERE / 'bootstrap.py').read_bytes()).decode()
    cmd = (HERE / 'Instalar.cmd.in').read_text().replace('@BOOT@', code).replace('@HASH@', sha256(payload).hexdigest())
    files = {'Instalar.cmd': cmd.replace('\n', '\r\n').encode('ascii'), 'package.pyz': payload,
             'LEIA-ME.txt': (HERE / 'LEIA-ME.txt').read_bytes(),
             'assinar.py': (HERE / 'assinar.py').read_bytes(),
             'cadastrar-ha.py': (HERE / 'cadastrar-ha.py').read_bytes(),
             }
    return archive(files)


if __name__ == '__main__':
    out = Path(sys.argv[1])
    out.write_bytes(build())
    print(sha256(out.read_bytes()).hexdigest(), out)
