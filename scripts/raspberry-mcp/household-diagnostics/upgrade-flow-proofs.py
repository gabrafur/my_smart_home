"""Root operator: flow_proofs for the alarm, garage gate and Zigbee monitor flows (route, household-diagnostics
records view and the internal fixed Recorder evidence reader of the state broker) (verbs: prepare, apply, verify, rollback).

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
                                       '5d7681970f293773f39c2527653cd8df0585c90757e83142cfbd32f176bbe19a',
                                       '277a24675ca0742c22b2066759d7225a278f716ee707c0fa87a66a7e7d7a53a9'),
    'diagnostics-broker.py': (Path('/usr/local/lib/raspberry-household-diagnostics/broker.py'), 'household-diagnostics/broker.py',
                              '646220d3278b7e6029f0c8d44e106dfdea18cd4774f222510a117e42d4394d62',
                              'ea963ca96c46a18c36ee6d5f9c94eb970aabdb95c4edd6c221b5fac8a706f98d'),
    'ha-states-broker.py': (Path('/usr/local/lib/raspberry-ha-states/broker.py'), 'ha-states/broker.py',
                            '3b3715d203629bf3247775c8c63b35a1ccd32fed9f56d9ced630b143e820ff38',
                            '5602ca51e28630807655e52c15e30c2f0294d8263a020820fb6b38d041ce7425'),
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
    tmp = path.with_name('.' + path.name + '.flow-proofs-tmp')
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
    rpc(1, 'initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'flow-proofs-verify', 'version': '1'}})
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
    tools, (proofs, probe, history) = mcp([
        ('infrastructure_read', {'host': 'raspberry', 'view': 'flow_proofs'}),
        ('infrastructure_read', {'host': 'raspberry', 'view': 'mqtt_probe'}),
        ('ha_history_read', {'host': 'raspberry', 'entity_id': 'binary_sensor.zigbee2mqtt_bridge_connection_state', 'days': 1})])
    v = proofs['value']
    report = {'files': files, 'catalog_flow_proofs': 'flow_proofs' in json.dumps(tools['infrastructure_read']['inputSchema']),
              'records_source': v.get('records_source'), 'recorder_source': v.get('recorder_source'),
              'proofs': [{k: p.get(k) for k in ('flow', 'verdict', 'reason', 'recorded', 'gate_position')} for p in v.get('proofs', [])],
              'mqtt_probe_still': probe['value'].get('probe_result'), 'history_still': history['value'].get('state'),
              'internal_tool_listed': 'ha_flow_evidence_read' in tools}
    ok = (all(files.values()) and report['catalog_flow_proofs'] and len(report['proofs']) == 3 and v.get('records_source') == 'observed'
          and v.get('recorder_source') in ('observed',) and not report['internal_tool_listed'] and report['mqtt_probe_still'] == 'ok')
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
