"""Root operator: keep the MCP audit journal and narrow operation_unavailable.

Verbs (one invocation each, no automatic retry): selftest, prepare, apply, verify, rollback.
- availability-route.mjs is installed beside the frontend routes and private-content-route.mjs is wrapped by
  compare-and-swap on its exact current bytes (kept beside the operator for rollback). The frontend loads the
  route per connection: new connections get it, open ones keep the old code until they reconnect.
- The raspberry-mcp journal namespace moves from /var/log (DietPi RAM log, truncated hourly) to /run:
  the drop-in is replaced and only that namespace's journald is restarted (journalctl --relinquish-var does
  not support namespaces; journald keeps open log streams in its descriptor store across the restart).
- The sealed expanded-server.mjs and operations.py are not touched.
"""
import hashlib
import json
import os
import socket
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = Path('/var/lib/raspberry-mcp/root/app')
ROUTE = APP / 'private-content-route.mjs'
MODULE = APP / 'availability-route.mjs'
JOURNAL_DROPIN = Path('/etc/systemd', 'journald' + '@' + 'raspberry-mcp.conf.d', 'limits.conf')
JOURNAL_UNIT = 'systemd-journald' + '@' + 'raspberry-mcp.service'
STATE = HERE
SAVED_ROUTE = STATE / 'BEFORE-AVAIL-private-content-route.mjs'
SAVED_DROPIN = STATE / 'BEFORE-AVAIL-journald-limits.conf'
ROUTE_BEFORE = 'e1e9a6a062c8f968319d2ff88db446bf7c1fa8b00ea31c132199639d7f2eaabd'
DROPIN_BEFORE = '10fe8d40922ade021ea003cb2c66459607b5b802d6ce3014e70996fe84655256'
ANCHOR = ("export function makePrivateContentRoute(...args) {\n"
          "  return makeChainRoute(makeRouterRoute(makeObservationRoute(makePreviousPrivateContentRoute(...args), args[2], args[3]), undefined, args[3]), undefined, args[3]);\n}\n")
WRAPPED = ("// Audit sink that waits for journald and specific codes for operation_unavailable; see availability-route.mjs.\n"
           "import {makeAvailabilityRoute, installAuditSink} from './availability-route.mjs';\n"
           "installAuditSink();\n"
           "export function makePrivateContentRoute(...args) {\n"
           "  return makeAvailabilityRoute(makeChainRoute(makeRouterRoute(makeObservationRoute(makePreviousPrivateContentRoute(...args), args[2], args[3]), undefined, args[3]), undefined, args[3]));\n}\n")
FILES = {
    'availability-route.mjs': (MODULE, '1fe0565342bdc37dca646a4b813e04cbf13141a93b1f660c93e925e5c4d711b2'),
    'journald-raspberry-mcp.conf': (JOURNAL_DROPIN, '70493f5cf8f101ab7561c88185938d536f33cc2185416aa88daac9ea894d84f6'),
}


def sha(b):
    return hashlib.sha256(b).hexdigest()


def need(ok, reason):
    if not ok:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def source(name):
    body = (HERE / name).read_bytes()
    need(sha(body) == FILES[name][1], 'source_hash_' + name.replace('.', '_').replace('-', '_'))
    return body


def derive(before):
    need(sha(before) == ROUTE_BEFORE, 'private_content_route_changed')
    text = before.decode()
    need(text.endswith(ANCHOR) and text.count(ANCHOR) == 1 and 'availability-route' not in text, 'private_content_route_anchor')
    return (text[:-len(ANCHOR)] + WRAPPED).encode()


def write(path, body, mode=0o644):
    tmp = path.with_name('.' + path.name + '.avail-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, 'wb') as h:
        h.write(body)
        h.flush()
        os.fsync(h.fileno())
    os.chown(tmp, 0, 0)
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def run(*argv):
    return subprocess.run(list(argv), capture_output=True, text=True, timeout=60)


def journal_paths():
    header = run('/usr/bin/journalctl', '--namespace=raspberry-mcp', '--header').stdout
    return sorted({line.split(':', 1)[1].strip() for line in header.splitlines() if line.startswith('File path:')})


def mcp_read_pages():
    """Read every page of the largest catalog dashboard through a new MCP connection (read only)."""
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(60)
    s.connect('/run/raspberry-mcp/mcp.sock')
    f = s.makefile('rwb')

    def rpc(i, method, params=None):
        f.write((json.dumps({'jsonrpc': '2.0', 'id': i, 'method': method, **({'params': params} if params else {})}) + '\n').encode())
        f.flush()
        while True:
            line = f.readline()
            if not line:
                return {}
            reply = json.loads(line)
            if reply.get('id') == i:
                return reply
    rpc(0, 'initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'audit-resilience-verify', 'version': '1'}})
    f.write(b'{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    f.flush()
    files = rpc(1, 'tools/call', {'name': 'project_files', 'arguments': {'host': 'raspberry', 'category': 'homeassistant', 'offset': 0}})
    rows = [r for r in (files.get('result', {}).get('structuredContent') or {}).get('files', []) if r['path'].endswith('/sistema.yaml')]
    if not rows:
        return {'pages': 0, 'failure': 'catalog_row_missing'}
    offset, pages, n = 0, 0, 2
    while offset is not None:
        value = rpc(n, 'tools/call', {'name': 'project_read', 'arguments': {'host': 'raspberry', 'file_id': rows[0]['file_id'], 'offset': offset}})
        n += 1
        content = value.get('result', {}).get('structuredContent') or {}
        if 'text' not in content:
            return {'pages': pages, 'failure': content.get('reason') or 'no_text'}
        pages, offset = pages + 1, content.get('next_offset')
    s.close()
    return {'pages': pages, 'failure': None}


def selftest():
    for name in FILES:
        source(name)
    return {'state': 'sources_match', 'files': sorted(FILES)}


def prepare():
    need(os.geteuid() == 0, 'root_required')
    selftest()
    after = derive(ROUTE.read_bytes())
    need(not MODULE.exists(), 'availability_module_already_present')
    need(sha(JOURNAL_DROPIN.read_bytes()) == DROPIN_BEFORE, 'journald_dropin_changed')
    return {'state': 'prepared', 'route_after': sha(after), 'journal_before': journal_paths()}


def apply():
    plan = prepare()
    route = ROUTE.read_bytes()
    SAVED_ROUTE.write_bytes(route)
    SAVED_DROPIN.write_bytes(JOURNAL_DROPIN.read_bytes())
    write(MODULE, source('availability-route.mjs'))
    write(ROUTE, derive(route))
    write(JOURNAL_DROPIN, source('journald-raspberry-mcp.conf'))
    restart = run('/usr/bin/systemctl', 'restart', JOURNAL_UNIT)
    return dict(plan, state='applied' if restart.returncode == 0 else 'uncertain',
                restart=restart.returncode, restart_err=restart.stderr[-300:], journal_after=journal_paths())


def verify():
    need(os.geteuid() == 0 and SAVED_ROUTE.exists(), 'nothing_applied')
    files = {name: target.exists() and sha(target.read_bytes()) == digest for name, (target, digest) in FILES.items()}
    route_ok = ROUTE.read_bytes() == derive(SAVED_ROUTE.read_bytes())
    read = mcp_read_pages()
    paths = journal_paths()
    # The old /var file stays readable until the hourly clear; the new lines must be in the /run file.
    live = [p for p in paths if p.startswith('/run/log/journal/')]
    recent = run('/usr/bin/journalctl', *('--file=' + p for p in live), '--since=-3min', '--output=cat', '--no-pager').stdout if live else ''
    audited = recent.count('"tool":"project_read"')
    ok = all(files.values()) and route_ok and read['failure'] is None and read['pages'] >= 14 and audited >= read['pages']
    return {'state': 'verified' if ok else 'not_verified', 'files': files, 'route_wrapped': route_ok,
            'dashboard_read': read, 'journal_paths': paths, 'project_read_audit_lines_3min': audited}


def rollback():
    need(os.geteuid() == 0 and SAVED_ROUTE.exists() and SAVED_DROPIN.exists(), 'nothing_to_roll_back')
    write(ROUTE, SAVED_ROUTE.read_bytes())
    write(JOURNAL_DROPIN, SAVED_DROPIN.read_bytes())
    if MODULE.exists():
        MODULE.unlink()
    restart = run('/usr/bin/systemctl', 'restart', JOURNAL_UNIT)
    return {'state': 'rolled_back', 'route_restored': sha(ROUTE.read_bytes()) == ROUTE_BEFORE,
            'dropin_restored': sha(JOURNAL_DROPIN.read_bytes()) == DROPIN_BEFORE, 'restart': restart.returncode}


if __name__ == '__main__':
    verb = sys.argv[1]
    need(verb in ('selftest', 'prepare', 'apply', 'verify', 'rollback'), 'verb')
    print(json.dumps({'selftest': selftest, 'prepare': prepare, 'apply': apply, 'verify': verify, 'rollback': rollback}[verb](), sort_keys=True))
