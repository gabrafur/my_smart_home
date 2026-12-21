"""Offline, side-by-side administrative installation. Never updates the active policy."""
import hashlib
import json
import os
from pathlib import Path
import pwd
import stat
import sys
import tempfile
import zipfile

ADMIN = Path('/usr/local/lib/raspberry-nodered-admin')
UNIT = Path('/etc/systemd/system/raspberry-nodered-admin@.service')
PINS = {
    'engine.py': '18255c391c388720d7a84de4fba7588f3ddf3cbe353cddd4aafbddf63d182b68',
    'gateway.py': 'cd413d14dd7734cef5fe55f923e8f905d674edfd198accf8eb65add9551f7a11',
    'coordination.py': '6b354a10b82c0cc3ad13119ab31f37d1da7b77755c0fe2d114b6c780b36d4493',
}


def require(ok, why):
    if not ok:
        raise ValueError(why)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def overlay(original, package):
    for name, pin in PINS.items():
        require(sha(original[name]) == pin, 'Base mudou em ' + name)
    c = original['coordination.py'].decode()
    ref = package.read('coordination.py').decode()
    start = 'class RootCoordinator:'
    end = '        need(not self.revoked() and self.engine_policy'
    helpers = ref[ref.index('NOTICE_TABS ='):ref.index(start)]
    methods = ref[ref.index('    def _review(self, binding):'):ref.index(end)]
    c = c[:c.index('    def admit(self, binding, approval_id):')] + methods + c[c.index(end):]
    c = c.replace(start, 'import socket\nfrom engine import Journal\n' + helpers + start, 1)
    g = original['gateway.py'].decode()
    ref = package.read('gateway.py').decode()
    begin, end = "        if method == 'validate':", '        # No credentials'
    g = g[:g.index(begin)] + ref[ref.index(begin):ref.index(end)] + g[g.index(end):]
    g = g.replace("'fresh_native_preflight_required':True",
                  "'owner_confirmation_enabled':'owner_confirmation_v1' in p,\n                    'fresh_native_preflight_required':True", 1)
    reasons = ref[ref.index(" 'review_profile_unconfirmed'"):ref.index("'owner_plan_inactive',") + len("'owner_plan_inactive',")]
    g = g.replace('SAFE_REASONS=', 'SAFE_REASONS=frozenset({' + reasons + '})|', 1)
    require('self.check_effect_review(bound, review)' in c, 'Proteção de efeitos ausente')
    result = {'coordination.py': c.encode(), 'gateway.py': g.encode()}
    for name, body in result.items():
        compile(body, name, 'exec')
    return result


def protected(path):
    for item in [path, *path.parents]:
        meta = item.lstat()
        require(meta.st_uid == 0 and not meta.st_mode & 0o022 and not item.is_symlink()
                and (stat.S_ISREG(meta.st_mode) if item == path else stat.S_ISDIR(meta.st_mode)),
                'Permissões inválidas em ' + str(item))
    return path.read_bytes()


def raspberry(package):
    policy = protected(ADMIN / 'policy.json')
    unit = protected(UNIT)
    lines = [line for line in unit.splitlines() if line.startswith(b"ExecStart=")]
    require(len(lines) == 1 and lines[0].endswith(b"/bootstrap.py " + sha(policy).encode()), "Política divergente")
    pins = json.loads(policy)['sources']
    require(set(pins) == {*PINS, 'bootstrap.py', 'fixed_transport.py', 'native_guard.py'}, 'Fontes divergentes')
    original = {name: protected(ADMIN / name) for name in pins}
    require(all(sha(original[k]) == v for k, v in pins.items()), 'Arquivo fora da política')
    backup = {**original, 'policy.json': policy, UNIT.name: unit}
    files = {'backup/' + k: v for k, v in backup.items()}
    files.update({'candidate/' + k: v for k, v in overlay(original, package).items()})
    for name in package.namelist():
        if name in ('owner_mobile.py', 'cadastrar-ha.py') or name.startswith('systemd/'):
            files['candidate/' + name] = package.read(name)
    compile(files['candidate/owner_mobile.py'], 'owner_mobile.py', 'exec')
    print('Raspberry: base e política conferidas. Cadastro do proprietário e ativação pendentes.')
    return files


REVIEW_USERS = tuple('nr-review-' + role for role in ('flows', 'controls', 'broker'))


def accounts():
    import grp
    missing, problems = [], []
    uids, gids = set(), set()
    for name in REVIEW_USERS:
        try:
            user = pwd.getpwnam(name)
        except KeyError:
            try:
                grp.getgrnam(name)
            except KeyError:
                missing.append(name)
                print(name, 'AUSENTE', flush=True)
            else:
                problems.append(name)
                print(name, 'grupo existente sem conta, verificar manualmente')
            continue
        if (user.pw_name != name or user.pw_uid <= 0 or user.pw_gid <= 0 or
                user.pw_uid in uids or user.pw_gid in gids or
                user.pw_shell not in ('/usr/sbin/nologin', '/sbin/nologin', '/bin/false', '/usr/bin/false')):
            problems.append(name)
            print(name, 'identidade, grupo ou shell incompatível')
        else:
            print(name, 'OK sem login')
        uids.add(user.pw_uid)
        gids.add(user.pw_gid)
    require(not problems, 'Contas incompatíveis. Nenhuma conta existente será modificada.')
    return missing


def repair():
    import subprocess
    require(os.geteuid() == 0 and 'microsoft' in os.uname().release.lower(), 'Use sudo no WSL do PC principal')
    for name in accounts():
        print('Criando conta local sem login', name, flush=True)
        subprocess.run(['/usr/sbin/useradd', '--system', '--user-group', '--no-create-home',
                        '--home-dir', '/nonexistent', '--shell', '/usr/sbin/nologin', name],
                       check=True, env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'})
    require(not accounts(), 'Criação incompleta. Execute o diagnóstico novamente.')


def wsl(package):
    require(not accounts(), 'Contas de revisão ausentes')
    print('WSL: contas conferidas. Chaves, concessões e emissor independente exigem cadastro externo.')
    return {name: package.read(name) for name in ('delegated-review.mjs', 'supervisor.mjs')}


def inventory(folder):
    items = list(folder.rglob('*'))
    require(all(not p.is_symlink() and p.lstat().st_uid == os.geteuid() and
                (p.is_dir() or (p.is_file() and p.stat().st_nlink == 1)) for p in items), 'Conteúdo inesperado')
    return {str(p.relative_to(folder)): sha(p.read_bytes()) for p in items if p.is_file()}


def stage(base, key, files, action):
    import fcntl
    fd = os.open(base, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        dest = base / key
        expected = {k: sha(v) for k, v in files.items()}
        if os.path.lexists(dest):
            require(not dest.is_symlink() and dest.is_dir() and dest.stat().st_uid == os.geteuid()
                    and stat.S_IMODE(dest.stat().st_mode) == 0o700 and inventory(dest) == expected,
                    'Cópia alterada. Preservada para inspeção.')
            if action == 'undo':
                quarantine = Path(tempfile.mkdtemp(prefix='retirado-' + key + '-', dir=base)) / 'version'
                dest.rename(quarantine)
                print('Cópia retirada e preservada em', quarantine)
            else:
                print('Cópia já conferida em', dest)
                return 'existing'
            return
        if action != 'install':
            print('Sem cópia instalada para este pacote.')
            return
        with tempfile.TemporaryDirectory(dir=base) as tmp:
            folder = Path(tmp) / 'version'
            folder.mkdir(mode=0o700)
            for name, data in files.items():
                target = folder / name
                target.parent.mkdir(parents=True, exist_ok=True)
                with target.open('xb') as stream:
                    stream.write(data)
                    stream.flush()
                    os.fsync(stream.fileno())
            require(inventory(folder) == expected, 'Falha de verificação')
            folder.rename(dest)
        print('Versão inativa instalada em', dest)
    finally:
        os.close(fd)


def main():
    os.umask(0o077)
    role, action = sys.argv[1:]
    if role == 'wsl' and action in ('diagnose', 'repair'):
        try:
            if action == 'diagnose':
                sys.exit(20 if accounts() else 0)
            return repair()
        except (OSError, ValueError) as error:
            sys.exit(str(error))
    require(os.geteuid() == 0 and role in ('pi', 'wsl') and action in ('check', 'install', 'undo'), 'Modo inválido')
    base = Path('/var/backups')
    require(base.resolve() == base and all(p.stat().st_uid == 0 and not p.stat().st_mode & 0o022
            for p in (base, *base.parents)), 'Diretório inseguro')
    with zipfile.ZipFile(sys.argv[0]) as package:
        files = (raspberry if role == 'pi' else wsl)(package)
    key = 'nr-owner-' + role + '-' + sha(Path(sys.argv[0]).read_bytes())[:16]
    result = stage(base, key, files, action)
    if result == 'existing' and role == 'wsl' and action == 'install':
        sys.exit(10)


if __name__ == '__main__':
    main()
