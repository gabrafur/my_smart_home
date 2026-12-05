"""Root operator: MQTT probe view for Eva and probe-based mosquitto component; Zigbee roles in household status
(verbs: prepare, apply, verify, rollback).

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
                                       '5c77d1f7105535324ec9d88932b0b19d7e916615d5129e64f7555cc4c089704e',
                                       '723dc9a8cff3b21c7af3dd8860f39b69fca02df1fe0c66d57a8bdfe0d2c06149'),
    'diagnostics-broker.py': (Path('/usr/local/lib/raspberry-household-diagnostics/broker.py'), 'household-diagnostics/broker.py',
                              'b7c184377b7c988f1a9119354089168e4cead028a1df1d1591340a8ad65f1c59',
                              '646220d3278b7e6029f0c8d44e106dfdea18cd4774f222510a117e42d4394d62'),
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
    tmp = path.with_name('.' + path.name + '.mqtt-view-tmp')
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
    rpc(1, 'initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'mqtt-view-verify', 'version': '1'}})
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
    tools, (probe, status, runs) = mcp([
        ('infrastructure_read', {'host': 'raspberry', 'view': 'mqtt_probe'}),
        ('household_status_read', {'host': 'raspberry'}),
        ('infrastructure_read', {'host': 'raspberry', 'view': 'automation_runs'})])
    p, st = probe['value'], status['value']
    by = {c.get('component'): c for c in st.get('components', [])}
    mosq, zig = by.get('mosquitto', {}), by.get('zigbee', {})
    report = {
        'files': files,
        'catalog_mqtt_probe': 'mqtt_probe' in json.dumps(tools['infrastructure_read']['inputSchema']),
        'mqtt_probe': {k: p.get(k) for k in ('state', 'probe_result', 'fresh', 'failed_step', 'isolation', 'round_trip_ms', 'age_seconds', 'collection_error')},
        'mosquitto': {k: mosq.get(k) for k in ('state', 'certainty', 'reasons')},
        'zigbee': {'state': zig.get('state'), 'reasons': zig.get('reasons'),
                   'roles': {k: {x: v.get(x) for x in ('total', 'online', 'offline', 'unknown')} for k, v in (zig.get('roles') or {}).items()},
                   'availability_basis': zig.get('availability_basis')},
        'overall': st.get('overall'),
        'automation_runs_still': runs['value'].get('state')}
    ok = (all(files.values()) and report['catalog_mqtt_probe'] and p.get('state') == 'observed' and p.get('probe_result') == 'ok'
          and mosq.get('certainty') == 'high' and mosq.get('state') == 'ok' and bool(zig.get('roles'))
          and report['automation_runs_still'] in ('observed', 'partial'))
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
