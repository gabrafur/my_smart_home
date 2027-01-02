"""Root operator: install the household router broker, its MCP route and the Home Assistant bridge.

Verbs (one invocation each, no automatic retry): prepare, apply, verify, upgrade, rollback.
- upgrade replaces installed broker/route/units whose bytes match a PREVIOUS release (kept beside this file).
- Sources are the repository files below, pinned by SHA-256; wheels come only from WHEELS and must match
  requirements.lock. The router URL is the host's default gateway, rendered into the installed policy and
  the units (the repository never stores it).
- private-content-route.mjs is wrapped by compare-and-swap on its exact current bytes (kept beside this file
  for rollback). The MCP frontend loads the route per connection: no service restart.
- Creates the `raspberry-router` system user, /usr/local/lib/raspberry-router (root, 0755), the Home
  Assistant folders .router-status (raspberry-router:<group of homeassistant/> 0750) and .router-requests (raspberry-router 0700).
"""
import hashlib
import json
import os
import pwd
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
SRC = Path('/mnt/data/docker/scripts/raspberry-mcp/router')
WHEELS = Path('/mnt/data/docker/.local-state/eva-maintenance/permanent-autonomy-20261115/closure-claude-1720/router-r1/wheels')
LIB = Path('/usr/local/lib/raspberry-router')
APP = Path('/var/lib/raspberry-mcp/root/app')
ROUTE = APP / 'private-content-route.mjs'
UNITS = Path('/etc/systemd/system')
HA = Path('/mnt/data/docker/homeassistant')
STATUS, REQUESTS = HA / '.router-status', HA / '.router-requests'
SAVED = HERE / 'BEFORE-ROUTER-private-content-route.mjs'
SOCK = '/run/raspberry-mcp/router.sock'
SECRETS = [Path('/mnt/data/docker/.local-secrets/router-admin-user.txt'), Path('/mnt/data/docker/.local-secrets/router-admin-password.txt')]
USER = 'raspberry-router'
ROUTE_BEFORE_SHA256 = '7779008c5f4fc52d0dfcf0cb013af53d124a5a16130fec40e7c1f4652dcca43b'
ROUTE_TAIL = ("export function makePrivateContentRoute(...args) {\n"
              "  return makeObservationRoute(makePreviousPrivateContentRoute(...args), args[2], args[3]);\n}\n")
ROUTE_NEW_TAIL = ("// Household router tools (router_read, router_action); see router-route.mjs.\n"
                  "import {makeRouterRoute} from './router-route.mjs';\n"
                  "export function makePrivateContentRoute(...args) {\n"
                  "  return makeRouterRoute(makeObservationRoute(makePreviousPrivateContentRoute(...args), args[2], args[3]), undefined, args[3]);\n}\n")
# name -> (sha256 of the repository file, installed path, rendered with the gateway)
SOURCES = {
    'broker.py': ('1f3e15732d231f8d514452d647ebd08934e857e07a638975b8b86837dbc9d1d6', LIB / 'broker.py', False),
    'mer.py': ('fdf2b9c3a7131de7d2c5db624eb8a9fa16b926a4660d4a0463f1255d20360a70', LIB / 'mer.py', False),
    'requirements.lock': ('d79ba00528d426c9285bb937d22b89c0cabb74a192fbb7a7f8432a6710eb785d', LIB / 'requirements.lock', False),
    'policy.template.json': ('a0f45909f0a3374e3a44d6bbdcf128abbaf2523870c11b331c17075ecd265695', LIB / 'policy.json', True),
    'router-route.mjs': ('e59d78b8a538b8c12eafeac9a5f90f95e336a3759138ded53aa0b200f791789d', APP / 'router-route.mjs', False),
    'raspberry-router.socket': ('e1099061315a45965a04d7fc4f63bad0bb1bdfc4f8a15f2f5b321299fd061d26', UNITS / 'raspberry-router.socket', False),
    'raspberry-router@.service': ('2c48adb8180114f0c7d04f6723c209ba60e77521e2aa527f324ea44021ae507e', UNITS / 'raspberry-router@.service', True),
    'raspberry-router-collect.service': ('92a7867f00d8a36145912d199012417233f347b8e704b1fd3ffe0bad27272def', UNITS / 'raspberry-router-collect.service', True),
    'raspberry-router-collect.timer': ('57976b83faf2e58a44a4d053aad9ae3cc2512689aa351a0a0d9511f2c0e183ad', UNITS / 'raspberry-router-collect.timer', False),
    'raspberry-router-requests.path': ('67ab0acdf61889dd8f7e4a3e2e669d3445a097080fe6f04c5fd2d2687c8cac7e', UNITS / 'raspberry-router-requests.path', False),
    'raspberry-router-requests.service': ('c62629afb4382d862a9d33fcee84482416eb339e42702e18b6d6b681aeb3f112', UNITS / 'raspberry-router-requests.service', True),
}
# Installed bytes of earlier releases that `upgrade` may replace (target name -> accepted SHA-256s).
PREVIOUS = {
    'broker.py': {'5896a1813e531043485cc3d435da6b86fbdc446066dc3240f6c7e1bc7000f0c5',
                  'b750bb8c466d3939dea738997bb8b744b3e268fb0b3b0b34c054883b087bf0ac',
                  '38f20c0906aebf6fcf92f998213653c09fafee338c9924227b6c8bc6355d2603',
                  '2a0cd1112a01c6e888fc4bd2899b782695f837298f8205e7bb63ee189ebaf0ba'},
    'router-route.mjs': {'a5dfb163d403582d4fee587cbc968dc9318aeb419f761cf111ec87d927b403de'},
    'mer.py': {'ba0f0fc5ff2071f51aceb2e4c413b3751337c1a8e7fad917a2a2b2335dad21c0'},
}
GUEST_LIMIT = b',\n  "set_guest": {"per_24h": 40, "spacing_seconds": 20}'
UNIT_NAMES = ('raspberry-router.socket', 'raspberry-router-collect.timer', 'raspberry-router-requests.path')


def sha(b):
    return hashlib.sha256(b).hexdigest()


def need(ok, reason):
    if not ok:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def gateway():
    out = subprocess.run(['/usr/sbin/ip', 'route', 'show', 'default'], capture_output=True, text=True, timeout=10).stdout.split()
    need('via' in out, 'default_gateway_missing')
    value = out[out.index('via') + 1]
    need(all(p.isdigit() and 0 <= int(p) <= 255 for p in value.split('.')) and value.count('.') == 3, 'default_gateway_invalid')
    return value


def sources(gw):
    out = {}
    for name, (digest, target, render) in SOURCES.items():
        body = (SRC / name).read_bytes()
        need(sha(body) == digest, 'source_changed:' + name)
        out[target] = body.replace(b'@ROUTER_GATEWAY@', gw.encode()) if render else body
        need(b'@ROUTER_GATEWAY@' not in out[target], 'unrendered:' + name)
    return out


def wheels():
    lock = (SRC / 'requirements.lock').read_text()
    pins = [line.split('--hash=sha256:')[1].strip() for line in lock.splitlines() if '--hash=sha256:' in line]
    found = {sha(p.read_bytes()) for p in WHEELS.glob('*.whl')}
    need(len(pins) == 3 and set(pins) <= found, 'wheels_missing_or_changed')


def derive(before):
    text = before.decode()
    need(sha(before) == ROUTE_BEFORE_SHA256, 'private_content_route_changed')
    need(text.endswith(ROUTE_TAIL) and text.count(ROUTE_TAIL) == 1 and 'router-route' not in text, 'private_content_route_anchor')
    return (text[:-len(ROUTE_TAIL)] + ROUTE_NEW_TAIL).encode()


def write(path, body, mode=0o644, uid=0, gid=0):
    tmp = path.with_name('.' + path.name + '.router-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, 'wb') as h:
        h.write(body)
        h.flush()
        os.fsync(h.fileno())
    os.chown(tmp, uid, gid)
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def run(*args, timeout=120):
    return subprocess.run(list(args), capture_output=True, text=True, timeout=timeout)


def broker_read():
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(60)
    s.connect(SOCK)
    s.sendall(json.dumps({'name': 'router_read', 'arguments': {'host': 'raspberry'}}).encode() + b'\n')
    s.shutdown(socket.SHUT_WR)
    out = b''
    while True:
        b = s.recv(65536)
        if not b:
            break
        out += b
    return json.loads(out)


def prepare():
    need(os.geteuid() == 0, 'root_required')
    gw = gateway()
    files = sources(gw)
    wheels()
    route = ROUTE.read_bytes()
    after = derive(route)
    need(all(p.is_file() for p in SECRETS), 'credential_source_missing')
    need(not LIB.exists() and not os.path.exists(SOCK) and not any(t.exists() for t in files if t.parent == UNITS), 'targets_already_present_inspect')
    return {'state': 'prepared', 'gateway_rendered': True, 'route_before': sha(route), 'route_after': sha(after),
            'files': {str(p): sha(b) for p, b in files.items()}}


def apply():
    plan = prepare()
    gw = gateway()
    files = sources(gw)
    route = ROUTE.read_bytes()
    SAVED.write_bytes(route)
    try:
        pwd.getpwnam(USER)
    except KeyError:
        r = run('/usr/sbin/useradd', '--system', '--no-create-home', '--home-dir', '/nonexistent', '--shell', '/usr/sbin/nologin', USER)
        need(r.returncode == 0, 'useradd_failed')
    uid, gid = pwd.getpwnam(USER).pw_uid, pwd.getpwnam(USER).pw_gid
    owner_gid = os.stat(HA).st_gid  # the owner's group already owns the Home Assistant tree
    LIB.mkdir(mode=0o755)
    os.chown(LIB, 0, 0)
    os.chmod(LIB, 0o755)
    for path, body in files.items():
        if path.parent != UNITS and path.parent != APP:
            write(path, body)
    venv = LIB / 'venv'
    r = run('/usr/bin/python3', '-m', 'venv', '--system-site-packages', str(venv))
    need(r.returncode == 0, 'venv_failed')
    r = run(str(venv / 'bin/pip'), 'install', '--no-index', '--no-deps', '--require-hashes', '--no-cache-dir',
            '--find-links', str(WHEELS), '-r', str(LIB / 'requirements.lock'), timeout=300)
    need(r.returncode == 0, 'wheel_install_failed')
    r = run(str(venv / 'bin/python'), '-I', '-c', 'import tplinkrouterc6u.client.c80, Crypto, macaddress')
    need(r.returncode == 0, 'venv_import_failed')
    STATUS.mkdir(exist_ok=True)
    os.chown(STATUS, uid, owner_gid)
    os.chmod(STATUS, 0o750)
    REQUESTS.mkdir(exist_ok=True)
    os.chown(REQUESTS, uid, gid)
    os.chmod(REQUESTS, 0o700)
    for path, body in files.items():
        if path.parent == UNITS or path.parent == APP:
            write(path, body)
    write(ROUTE, derive(route))
    reload = run('/usr/bin/systemctl', 'daemon-reload')
    enable = run('/usr/bin/systemctl', 'enable', '--now', *UNIT_NAMES)
    first = run('/usr/bin/systemctl', 'start', 'raspberry-router-collect.service', timeout=120)
    time.sleep(1)
    return dict(plan, state='applied' if reload.returncode == enable.returncode == 0 else 'uncertain',
                reload=reload.returncode, enable=enable.returncode, enable_err=enable.stderr[-400:],
                first_collect=first.returncode, first_collect_err=first.stderr[-400:])


def verify():
    need(os.geteuid() == 0 and SAVED.exists(), 'nothing_applied')
    gw = gateway()
    files = {str(p): p.exists() and sha(p.read_bytes()) == sha(b) for p, b in sources(gw).items()}
    route_ok = ROUTE.read_bytes() == derive(SAVED.read_bytes())
    active = {u: run('/usr/bin/systemctl', 'is-active', u).stdout.strip() for u in UNIT_NAMES}
    read = broker_read()
    status = {}
    try:
        status = json.loads((STATUS / 'snapshot.json').read_text())
    except (OSError, ValueError):
        pass
    coll = read.get('collection') or {}
    ok = all(files.values()) and route_ok and all(v == 'active' for v in active.values()) and read.get('state') == 'observed' \
        and coll.get('available') and status.get('schema') == 'router_status_v1'
    return {'state': 'verified' if ok else 'not_verified', 'files': files, 'route_wrapped': route_ok, 'units': active,
            'broker_state': read.get('state'), 'broker_reason': read.get('reason'),
            'collection': {k: coll.get(k) for k in ('source', 'available', 'age_seconds', 'collection_error')},
            'sample': {'firmware': read.get('firmware'), 'wan_connected': (read.get('wan') or {}).get('connected'),
                       'channels_in_use': {b: r.get('channel_in_use') for b, r in (read.get('radios') or {}).items()},
                       'clients_online': (read.get('clients') or {}).get('online')},
            'status_file': {'schema': status.get('schema'), 'available': status.get('available')}}


def upgrade():
    need(os.geteuid() == 0 and SAVED.exists() and LIB.exists(), 'nothing_applied')
    files = sources(gateway())
    changed = {}
    for name, (_, target, _) in SOURCES.items():
        current = target.read_bytes()
        if current == files[target]:
            continue
        # The policy carries the gateway, so its previous release is known by content: the same file without the guest limit.
        known = sha(current) in PREVIOUS.get(name, set()) or (name == 'policy.template.json' and current == files[target].replace(GUEST_LIMIT, b''))
        need(known, 'installed_file_not_a_known_release:' + name)
        (HERE / ('BEFORE-UPGRADE-' + name)).write_bytes(current)
        changed[name] = [sha(current), sha(files[target])]
    for name, (_, target, _) in SOURCES.items():
        if name in changed:
            write(target, files[target])
    if any(n.endswith(('.service', '.socket', '.timer', '.path')) for n in changed):
        run('/usr/bin/systemctl', 'daemon-reload')
    first = run('/usr/bin/systemctl', 'start', 'raspberry-router-collect.service', timeout=120)
    return {'state': 'upgraded' if changed else 'already_current', 'changed': changed, 'collect': first.returncode}


def rollback():
    need(os.geteuid() == 0 and SAVED.exists(), 'nothing_to_roll_back')
    run('/usr/bin/systemctl', 'disable', '--now', *UNIT_NAMES)
    write(ROUTE, SAVED.read_bytes())
    for _, target, _ in SOURCES.values():
        if target.exists():
            target.unlink()
    if LIB.exists():
        shutil.rmtree(LIB)
    run('/usr/bin/systemctl', 'daemon-reload')
    return {'state': 'rolled_back', 'route_restored': sha(ROUTE.read_bytes()) == ROUTE_BEFORE_SHA256,
            'kept': ['/var/lib/raspberry-router', str(STATUS), str(REQUESTS), 'user ' + USER]}


if __name__ == '__main__':
    verb = sys.argv[1]
    need(verb in ('prepare', 'apply', 'verify', 'upgrade', 'rollback'), 'verb')
    print(json.dumps({'prepare': prepare, 'apply': apply, 'verify': verify, 'upgrade': upgrade, 'rollback': rollback}[verb](), sort_keys=True))
