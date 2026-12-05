"""Root operator: flow_proofs Zigbee ordering fix (the bridge return must follow the disconnection) in the
infrastructure route (verbs: prepare, apply, verify, rollback).

Compare-and-swap on the exact installed infrastructure route and household-diagnostics broker; before-images are
kept beside this operator. The socket starts one broker per request and the frontend loads routes per connection,
so nothing restarts. Verification is read-only over one fresh MCP connection. One invocation per verb; no retry.
"""
import hashlib, json, os, socket, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = Path('/mnt/data/docker/scripts/raspberry-mcp')
FILES = {
    'infrastructure-observation.mjs': (Path('/var/lib/raspberry-mcp/root/app/infrastructure-observation.mjs'),
                                       'ha-states/infrastructure-observation.mjs',
                                       '40454065ff65dd0c4e086d3a9e13a0459747f1f211a5f97be12f2de4fdb507bb',
                                       '678bed6aa71a14bfb02392e7584b0db12394a4ae0d4009f47a84e60764db7637'),
}


def sha(b):
    return hashlib.sha256(b).hexdigest()


def need(ok, reason):
    if not ok:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def body(name):
    _, source, _, after = FILES[name]
    data = (REPO / source).read_bytes()
    need(sha(data) == after, 'source_mismatch_' + name)
    return data


def saved(name):
    return HERE / ('BEFORE-' + name)


def write(path, data):
    tmp = path.with_name('.' + path.name + '.zigbee-order-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'wb') as h:
        h.write(data); h.flush(); os.fsync(h.fileno())
    os.chown(tmp, 0, 0); os.chmod(tmp, 0o644); os.replace(tmp, path)


def mcp(calls):
    s = socket.socket(socket.AF_UNIX); s.settimeout(120); s.connect('/run/raspberry-mcp/mcp.sock')
    buf = b''

    def rpc(i, method, params, notify=False):
        nonlocal buf
        msg = {'jsonrpc': '2.0', 'method': method, 'params': params}
        if not notify:
            msg['id'] = i
        s.sendall(json.dumps(msg).encode() + b'\n')
        if notify:
            return None
        while True:
            while b'\n' in buf:
                line, buf = buf.split(b'\n', 1)
                if line.strip():
                    reply = json.loads(line)
                    if reply.get('id') == i:
                        return reply
            chunk = s.recv(1 << 20)
            if not chunk:
                raise RuntimeError('closed')
            buf += chunk
    rpc(1, 'initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'zigbee-order-verify', 'version': '1'}})
    rpc(None, 'notifications/initialized', {}, notify=True)
    tools = {t['name']: t for t in rpc(2, 'tools/list', {})['result']['tools']}
    out = []
    for n, (name, args) in enumerate(calls):
        reply = rpc(10 + n, 'tools/call', {'name': name, 'arguments': args})
        result = reply.get('result') or {}
        out.append({'error': reply.get('error'), 'is_error': result.get('isError'), 'value': result.get('structuredContent') or {}})
    s.close()
    return tools, out


def prepare():
    need(os.geteuid() == 0, 'root_required')
    for name, (path, _, before, _) in FILES.items():
        need(sha(path.read_bytes()) == before, 'installed_not_expected_' + name)
        need(not saved(name).exists(), 'before_image_exists_inspect')
        body(name)
    return {'state': 'prepared', 'files': {n: [b, a] for n, (_, _, b, a) in FILES.items()}}


def apply():
    plan = prepare()
    data = {name: body(name) for name in FILES}
    for name, (path, _, _, _) in FILES.items():
        saved(name).write_bytes(path.read_bytes())
    for name, (path, _, _, _) in FILES.items():
        write(path, data[name])
    return dict(plan, state='applied')


def verify():
    need(os.geteuid() == 0 and all(saved(n).exists() for n in FILES), 'nothing_applied')
    files = {n: sha(p.read_bytes()) == a for n, (p, _, _, a) in FILES.items()}
    tools, (proofs, linkage) = mcp([
        ('infrastructure_read', {'host': 'raspberry', 'view': 'flow_proofs'}),
        ('infrastructure_read', {'host': 'raspberry', 'view': 'restore_linkage'})])
    by = {p.get('flow'): p for p in proofs['value'].get('proofs', [])}
    z = by.get('zigbee_monitor', {})
    ordered = z.get('verdict') != 'confirmed' or not z.get('bridge_up_at') or z['bridge_up_at'] > z['bridge_down_at']
    report = {'files': files, 'zigbee': {k: z.get(k) for k in ('verdict', 'reason', 'bridge_down_at', 'bridge_up_at')},
              'others': {f: [p.get('verdict'), p.get('reason')] for f, p in by.items() if f != 'zigbee_monitor'},
              'restore_linkage_still': linkage['value'].get('linkage')}
    ok = all(files.values()) and len(by) == 3 and ordered and report['restore_linkage_still']
    return dict(report, state='verified' if ok else 'not_verified')


def rollback():
    need(os.geteuid() == 0 and all(saved(n).exists() for n in FILES), 'nothing_to_roll_back')
    for name, (path, _, before, _) in FILES.items():
        data = saved(name).read_bytes()
        need(sha(data) == before, 'before_image_corrupt_' + name)
        write(path, data)
    return {'state': 'rolled_back', 'files': {n: sha(p.read_bytes()) == b for n, (p, _, b, _) in FILES.items()}}


if __name__ == '__main__':
    verb = sys.argv[1]
    need(verb in ('prepare', 'apply', 'verify', 'rollback'), 'verb')
    print(json.dumps({'prepare': prepare, 'apply': apply, 'verify': verify, 'rollback': rollback}[verb](), sort_keys=True))
