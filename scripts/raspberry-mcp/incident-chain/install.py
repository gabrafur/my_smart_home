"""Root operator: install the read-only incident chain broker and its MCP route.

Verbs (one invocation each, no automatic retry): selftest, prepare, apply, verify, rollback.
- Sources are this directory's files, pinned by SHA-256 below (selftest checks them without root).
- private-content-route.mjs is wrapped by compare-and-swap on its exact current bytes, kept beside this file
  for rollback. The MCP frontend loads the route per connection: no service restart.
- The broker only opens the event registry and the task store read-only (CAP_DAC_READ_SEARCH, no network).
"""
import hashlib
import json
import os
import socket
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
LIB = Path('/usr/local/lib/raspberry-incident-chain')
APP = Path('/var/lib/raspberry-mcp/root/app')
UNITS = Path('/etc/systemd/system')
ROUTE = APP / 'private-content-route.mjs'
SAVED = HERE / 'BEFORE-CHAIN-private-content-route.mjs'
SOCK = '/run/raspberry-mcp/incident-chain.sock'
ROUTE_BEFORE = '258524d6b327d0bd3f7b7736b4d6ff9c61b406f4c8bb608e89818dc24528c267'
ANCHOR = ("export function makePrivateContentRoute(...args) {\n"
          "  return makeRouterRoute(makeObservationRoute(makePreviousPrivateContentRoute(...args), args[2], args[3]), undefined, args[3]);\n}\n")
WRAPPED = ("// Read-only incident chain (incident_chain_read); see chain-route.mjs.\n"
           "import {makeChainRoute} from './chain-route.mjs';\n"
           "export function makePrivateContentRoute(...args) {\n"
           "  return makeChainRoute(makeRouterRoute(makeObservationRoute(makePreviousPrivateContentRoute(...args), args[2], args[3]), undefined, args[3]), undefined, args[3]);\n}\n")
# name -> (target, sha256 of the reviewed source)
FILES = {
    'broker.py': (LIB / 'broker.py', '538b9e1d3b523786af9a716505a3b146bc741f34fc82ca93f925a9e1e903d2da'),
    'chain-route.mjs': (APP / 'chain-route.mjs', 'e42004c050fbe9fb5f3a79b4a5c9154533aaf2ab3caded36d7659244eb9c9e3c'),
    'raspberry-incident-chain.socket': (UNITS / 'raspberry-incident-chain.socket', 'da254a9300a32207010e30e73fb1a616382a1c7c6c81f8c4a071954ee3e8ad23'),
    'raspberry-incident-chain@.service': (UNITS / 'raspberry-incident-chain@.service', '2243c21a80b0a5dc91b8d31aeeac5bd5c31616e0a7a79659cb9f3efca1e1e7f5'),
}


def sha(b):
    return hashlib.sha256(b).hexdigest()


def need(ok, reason):
    if not ok:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def source(name):
    body = (HERE / name).read_bytes()
    need(sha(body) == FILES[name][1], 'source_hash_' + name.replace('.', '_').replace('@', '_').replace('-', '_'))
    return body


def derive(before):
    need(sha(before) == ROUTE_BEFORE, 'private_content_route_changed')
    text = before.decode()
    need(text.endswith(ANCHOR) and text.count(ANCHOR) == 1 and 'chain-route' not in text, 'private_content_route_anchor')
    return (text[:-len(ANCHOR)] + WRAPPED).encode()


def write(path, body, mode=0o644):
    tmp = path.with_name('.' + path.name + '.chain-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, 'wb') as h:
        h.write(body)
        h.flush()
        os.fsync(h.fileno())
    os.chown(tmp, 0, 0)
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def systemctl(*args):
    return subprocess.run(['/usr/bin/systemctl', *args], capture_output=True, text=True, timeout=60)


def broker_read():
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(25)
    s.connect(SOCK)
    s.sendall(json.dumps({'name': 'incident_chain_read', 'arguments': {'host': 'raspberry', 'window_hours': 168}}).encode() + b'\n')
    s.shutdown(socket.SHUT_WR)
    out = b''
    while True:
        b = s.recv(65536)
        if not b:
            break
        out += b
    return json.loads(out)


def selftest():
    for name in FILES:
        source(name)
    return {'state': 'sources_match', 'files': sorted(FILES)}


def prepare():
    need(os.geteuid() == 0, 'root_required')
    selftest()
    after = derive(ROUTE.read_bytes())
    need(not LIB.exists() and not os.path.exists(SOCK) and not any(t.exists() for t, _ in FILES.values()), 'targets_already_present_inspect')
    return {'state': 'prepared', 'route_after': sha(after)}


def apply():
    plan = prepare()
    route = ROUTE.read_bytes()
    SAVED.write_bytes(route)
    LIB.mkdir(mode=0o755)
    for name, (target, _) in FILES.items():
        write(target, source(name))
    write(ROUTE, derive(route))
    reload = systemctl('daemon-reload')
    enable = systemctl('enable', '--now', 'raspberry-incident-chain.socket')
    return dict(plan, state='applied' if reload.returncode == enable.returncode == 0 else 'uncertain',
                reload=reload.returncode, enable=enable.returncode, enable_err=enable.stderr[-300:])


def verify():
    need(os.geteuid() == 0 and SAVED.exists(), 'nothing_applied')
    files = {name: target.exists() and sha(target.read_bytes()) == digest for name, (target, digest) in FILES.items()}
    route_ok = ROUTE.read_bytes() == derive(SAVED.read_bytes())
    active = systemctl('is-active', 'raspberry-incident-chain.socket').stdout.strip()
    read = broker_read()
    chains = read.get('chains') or []
    return {'state': 'verified' if all(files.values()) and route_ok and active == 'active' and read.get('state') == 'observed' else 'not_verified',
            'files': files, 'route_wrapped': route_ok, 'socket': active, 'broker_state': read.get('state'),
            'collection_error': read.get('collection_error'), 'chains_7d': read.get('total'),
            'unlinked_notifications': read.get('unlinked_notifications'),
            'sample': [{'link': (c['sends'][-1] if c['sends'] else {}).get('link_basis'), 'verification': c['verification']['state']}
                       for c in chains[:5]]}


def rollback():
    need(os.geteuid() == 0 and SAVED.exists(), 'nothing_to_roll_back')
    systemctl('disable', '--now', 'raspberry-incident-chain.socket')
    write(ROUTE, SAVED.read_bytes())
    for target, _ in FILES.values():
        if target.exists():
            target.unlink()
    if LIB.exists() and not any(LIB.iterdir()):
        LIB.rmdir()
    systemctl('daemon-reload')
    return {'state': 'rolled_back', 'route_restored': sha(ROUTE.read_bytes()) == ROUTE_BEFORE}


if __name__ == '__main__':
    verb = sys.argv[1]
    need(verb in ('selftest', 'prepare', 'apply', 'verify', 'rollback'), 'verb')
    print(json.dumps({'selftest': selftest, 'prepare': prepare, 'apply': apply, 'verify': verify, 'rollback': rollback}[verb](), sort_keys=True))
