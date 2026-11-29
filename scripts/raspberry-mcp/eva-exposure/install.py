"""Root operator: nightly Eva exposure (verbs: selftest, prepare, apply, verify, rollback).

Installs the v2 read broker and route of ha_states_read (compare-and-swap on the exact v1
bytes), the reconcile with its rules and seed policy, the sudo helper and a sudoers rule
that lets only the invoking user run that helper with no argument or --dry-run. The
installed policy is not rewritten here: the first `eva-exposure` stage does that. Every
previous byte is kept beside this file for rollback, which also restores the v1 policy
(the v1 broker cannot read a generated v2 policy). No service is restarted: the broker
runs per connection and the frontend loads the route per connection. No automatic retry.
"""
import hashlib, json, os, pwd, re, socket, subprocess, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = Path('/var/lib/raspberry-mcp/root/app')
STATES = Path('/usr/local/lib/raspberry-ha-states')
LIB = Path('/usr/local/lib/raspberry-eva-exposure')
HELPER = Path('/usr/local/sbin/smart-home-eva-exposure-reconcile')
SUDOERS = Path('/etc/sudoers.d/smart-home-eva-exposure')
STATE_DIR = Path('/var/lib/raspberry-eva-exposure')
SOCK = '/run/raspberry-mcp/ha-states.sock'
POLICY = STATES / 'policy.json'
POLICY_V1 = 'b0dfa83338ca355118c0e6e48076ecf57b76681fe22ef668287b52ce4a2a7f67'
# name -> (target, repository source, installed sha256 or None when new, new sha256, mode)
FILES = {
    'states-route.mjs': (APP / 'states-route.mjs', 'ha-states/states-route.mjs',
                         '58033209d2dc400dd94b58a6a1ce633205237f7cf46820d4afe079ad5a3e9a8f', 'e8370724ee61f110a9eef74f763b96f3cc60519e82db2656112a94f437c39c38', 0o644),
    'broker.py': (STATES / 'broker.py', 'ha-states/broker.py',
                  '6aa1704eca341f3c45edeac4b73106552ceaacc8dff2283c22683b289f520bfb', '8883ec20b132f60a6279b1353fe4c5b3e783fa86694c4a43d710bcce76a90bd6', 0o644),
    'reconcile.py': (LIB / 'reconcile.py', 'eva-exposure/reconcile.py', None, '4be9f6cae8457b2c61af8b1bff39c55586a023a00f9354006b6cb62d40a46d05', 0o644),
    'rules.json': (LIB / 'rules.json', 'eva-exposure/rules.json', None, '93b0a933d44e1277d9100fed2821ba0a8ddbfdcbfed4d90bc8bfdd09070b060e', 0o644),
    'pinned.json': (LIB / 'pinned.json', 'ha-states/policy.json', None, '0131e903b71dc79f4a51953cd97a7eb8171d9da1b683b6cc0d9f5bf6db9ad83a', 0o644),
    'smart-home-eva-exposure-reconcile': (HELPER, 'eva-exposure/smart-home-eva-exposure-reconcile', None, '55b7dc80e4038be13a69dd59dc7457de28fcd5b683b145cfd9cd628a1bae1364', 0o755),
}


def sha(body):
    return hashlib.sha256(body).hexdigest()


def need(ok, reason):
    if not ok:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def source(name):
    bundled = HERE / 'sources' / name
    path = bundled if bundled.is_file() else HERE.parent / FILES[name][1]
    body = path.read_bytes()
    need(sha(body) == FILES[name][3], 'source_hash_' + re.sub(r'[^a-z]', '_', name))
    return body


def invoker():
    user = os.environ.get('SUDO_USER', '')
    need(re.fullmatch(r'[a-z_][a-z0-9_-]{0,31}', user) and user != 'root', 'sudo_user_required')
    pwd.getpwnam(user)
    return user


def sudoers_body(user):
    return ('# Nightly Eva exposure stage (docs/EXPOSICAO_ENTIDADES_EVA.md): helper only, no other arguments.\n'
            '%s ALL=(root) NOPASSWD: %s "", %s --dry-run\n' % (user, HELPER, HELPER)).encode()


def write(path, body, mode):
    tmp = path.with_name('.' + path.name + '.eva-exposure-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(body); handle.flush(); os.fsync(handle.fileno())
    os.chown(tmp, 0, 0); os.chmod(tmp, mode); os.replace(tmp, path)


def visudo(path):
    return subprocess.run(['/usr/sbin/visudo', '-cf', str(path)], capture_output=True, text=True, timeout=30).returncode == 0


def broker_read(arguments):
    s = socket.socket(socket.AF_UNIX); s.settimeout(25); s.connect(SOCK)
    s.sendall(json.dumps({'name': 'ha_states_read', 'arguments': dict(host='raspberry', **arguments)}).encode() + b'\n')
    s.shutdown(socket.SHUT_WR); out = b''
    while True:
        chunk = s.recv(65536)
        if not chunk: break
        out += chunk
    return json.loads(out)


def selftest():
    for name in FILES:
        source(name)
    return {'state': 'sources_match', 'files': sorted(FILES)}


def prepare():
    need(os.geteuid() == 0, 'root_required')
    user = invoker()
    for name, (path, _, before, _, _) in FILES.items():
        source(name)
        need((not path.exists()) if before is None else sha(path.read_bytes()) == before, 'installed_bytes_' + re.sub(r'[^a-z]', '_', name))
    need(sha(POLICY.read_bytes()) == POLICY_V1, 'installed_policy_not_v1')
    need(not SUDOERS.exists() and not LIB.exists(), 'targets_already_present_inspect')
    return {'state': 'prepared', 'sudo_user': user, 'files': {n: v[3] for n, v in FILES.items()}}


def apply():
    plan = prepare()
    saved = HERE / 'BEFORE'
    saved.mkdir(mode=0o700)
    (saved / 'policy.json').write_bytes(POLICY.read_bytes())
    for name, (path, _, before, _, _) in FILES.items():
        if before is not None:
            (saved / name).write_bytes(path.read_bytes())
    LIB.mkdir(mode=0o755); os.chown(LIB, 0, 0)
    # Broker first (it reads v1 and v2 policies), then the route that admits the new arguments.
    for name in ('broker.py', 'reconcile.py', 'rules.json', 'pinned.json', 'smart-home-eva-exposure-reconcile', 'states-route.mjs'):
        path, *_ , mode = FILES[name]
        write(path, source(name), mode)
    candidate = SUDOERS.with_name('.smart-home-eva-exposure.candidate')
    candidate.write_bytes(sudoers_body(plan['sudo_user'])); os.chmod(candidate, 0o440)
    need(visudo(candidate), 'sudoers_invalid')
    os.replace(candidate, SUDOERS)
    return dict(plan, state='applied', sudoers_valid=visudo(SUDOERS))


def verify():
    need(os.geteuid() == 0, 'root_required')
    files = {name: path.is_file() and sha(path.read_bytes()) == after for name, (path, _, _, after, _) in FILES.items()}
    sudoers = SUDOERS.is_file() and visudo(SUDOERS) and SUDOERS.read_bytes() == sudoers_body(invoker())
    dry = subprocess.run([str(HELPER), '--dry-run'], capture_output=True, text=True, timeout=90)
    one = broker_read({'entity_id': 'sensor.raspberry_pi_load_5m'})
    listing = broker_read({'domain': 'sensor', 'search': 'raspberry'})
    ok = all(files.values()) and sudoers and dry.returncode == 0 and one.get('state') == 'observed' \
        and listing.get('state') == 'observed'
    return {'state': 'verified' if ok else 'not_verified', 'files': files, 'sudoers': sudoers,
            'dry_run_exit': dry.returncode, 'dry_run': dry.stdout.strip()[:400],
            'broker_single': one.get('state'), 'broker_listing': listing.get('state'), 'listing_total': listing.get('total')}


def rollback():
    need(os.geteuid() == 0, 'root_required')
    saved = HERE / 'BEFORE'
    need((saved / 'policy.json').is_file(), 'nothing_to_roll_back')
    write(POLICY, (saved / 'policy.json').read_bytes(), 0o644)
    for name in ('states-route.mjs', 'broker.py'):
        write(FILES[name][0], (saved / name).read_bytes(), 0o644)
    SUDOERS.unlink(missing_ok=True)
    HELPER.unlink(missing_ok=True)
    for name in ('reconcile.py', 'rules.json', 'pinned.json'):
        FILES[name][0].unlink(missing_ok=True)
    if LIB.exists() and not any(LIB.iterdir()):
        LIB.rmdir()
    return {'state': 'rolled_back_to_v1', 'policy_v1': sha(POLICY.read_bytes()) == POLICY_V1,
            'state_dir_kept': STATE_DIR.exists()}


if __name__ == '__main__':
    verb = sys.argv[1]
    actions = {'selftest': selftest, 'prepare': prepare, 'apply': apply, 'verify': verify, 'rollback': rollback}
    need(verb in actions, 'verb')
    print(json.dumps(actions[verb](), sort_keys=True))
