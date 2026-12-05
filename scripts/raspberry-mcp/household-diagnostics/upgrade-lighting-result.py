"""Root operator: per-lamp result closed by the exterior-lighting flow (flow_target_result and closed_* flow_outcome)
in the household-diagnostics automation_runs view and the infrastructure route description (verbs: prepare, apply,
verify, rollback).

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
                                       '678bed6aa71a14bfb02392e7584b0db12394a4ae0d4009f47a84e60764db7637',
                                       'e890835d62a30454ff9e78280c30cc7ee42e55aed3ff6b1dd53f5fffb612cf58'),
    'diagnostics-broker.py': (Path('/usr/local/lib/raspberry-household-diagnostics/broker.py'), 'household-diagnostics/broker.py',
                              'eb73cd730c0bfb7398c8ae2f11ea0d519dd471b238d3b7a7763bde74ae3a90c0',
                              '9d95ea267fcce80e526bdab66a8511a6a677599f60297d06d23ae04851b84dd4'),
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
    tmp = path.with_name('.' + path.name + '.lighting-result-tmp')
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
    rpc(1, 'initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'lighting-result-verify', 'version': '1'}})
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
    tools, (runs, linkage, proofs) = mcp([
        ('infrastructure_read', {'host': 'raspberry', 'view': 'automation_runs'}),
        ('infrastructure_read', {'host': 'raspberry', 'view': 'restore_linkage'}),
        ('infrastructure_read', {'host': 'raspberry', 'view': 'flow_proofs'})])
    run = (runs['value'].get('runs') or [{}])[0]
    closed = run.get('flow_target_result') or {}
    report = {'files': files, 'catalog': 'flow_target_result' in tools['infrastructure_read'].get('description', ''),
              'runs_state': runs['value'].get('state'), 'operation_id': run.get('operation_id'),
              'flow_outcome': run.get('flow_outcome'),
              'closed': {k: closed.get(k) for k in ('outcome', 'close_reason', 'notice', 'command_repeated')},
              'closed_targets': [[t.get('device'), t.get('verdict'), t.get('failure_code')] for t in closed.get('targets', [])],
              'restore_linkage_state': linkage['value'].get('state'), 'flow_proofs_still': len(proofs['value'].get('proofs', []))}
    ok = (all(files.values()) and report['catalog'] and 'flow_target_result' in run
          and report['restore_linkage_state'] == 'observed' and report['flow_proofs_still'] == 3)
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
