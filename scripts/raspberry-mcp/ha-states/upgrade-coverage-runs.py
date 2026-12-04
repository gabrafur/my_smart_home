"""Root operator: Eva coverage view, automation run evidence and whole-house entity pages (verbs: prepare, apply, verify, rollback).

- ha_states_read v5: view=coverage (state broker, route and unit with device/area registries read-only).
- infrastructure_read view=automation_runs (household-diagnostics broker and infrastructure route).
- lights route: response limit 32 KiB -> 1 MiB so a full ha_entities_read page arrives. The installed route still
  carries the pre-migration action names (host-identity migration pending), so only that one constant is patched
  in the installed bytes; host-identity/migrate.py pins the result.
Compare-and-swap on the exact installed bytes; before-images are kept beside this operator for rollback. Only
`systemctl daemon-reload` (unit template); the socket starts one broker per request and the frontend loads routes
per connection. One invocation per verb; no retry.
"""
import hashlib, json, os, socket, subprocess, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = Path('/mnt/data/docker/scripts/raspberry-mcp')
APP = Path('/var/lib/raspberry-mcp/root/app')
LIMIT_OLD = b"if(out.length+b.length>32768)return finish(Error('lights_response_limit'))"
LIMIT_NEW = b"if(out.length+b.length>1048576)return finish(Error('lights_response_limit'))"
# name -> (target, repository source or None when derived, installed sha256, new sha256)
FILES = {
    'ha-states-broker.py': (Path('/usr/local/lib/raspberry-ha-states/broker.py'), 'ha-states/broker.py',
                            '89e76f312c78ea761817c9820b73f729e18f2ed3fdf3496f7461e071926c2d4b',
                            '3b3715d203629bf3247775c8c63b35a1ccd32fed9f56d9ced630b143e820ff38'),
    'states-route.mjs': (APP / 'states-route.mjs', 'ha-states/states-route.mjs',
                         'b08a3167f45b7a3e3a4e6a40b907ddbf137e79af6ec8e37a0c6fd90ebad6aba8',
                         'e39385d42fc477f5d4b0b9a485af69fe3f0379d3c2ac136a3d36d20f1368931c'),
    'raspberry-ha-states@.service': (Path('/etc/systemd/system/raspberry-ha-states@.service'), 'ha-states/raspberry-ha-states@.service',
                                     '31d384cd3cdf750369c2848619ef1edcc3f9a24f11f831ed9945606704d2be25',
                                     '0347f98897a8eead0cb3a86dfbed262751ab868153ef2290b1f6296374aff265'),
    'infrastructure-observation.mjs': (APP / 'infrastructure-observation.mjs', 'ha-states/infrastructure-observation.mjs',
                                       'b72603f786b8b719d5fca6f2c2eed1800c0a34bfc3f7d5923a727e88f7818cac',
                                       '5c77d1f7105535324ec9d88932b0b19d7e916615d5129e64f7555cc4c089704e'),
    'diagnostics-broker.py': (Path('/usr/local/lib/raspberry-household-diagnostics/broker.py'), 'household-diagnostics/broker.py',
                              '610e87d3d13b41efe573bfe7d956fb3920f6c0e4988491a2781142193be2738b',
                              '67f79056f64df5dd3de112df039838db44110010a2f536f11f91252572371670'),
    'lights-route.mjs': (APP / 'lights-route.mjs', None,
                         'f0b87b86205014df1bfda12f3b46477d1f354424225149c0fe869d6d89e64dac',
                         'f2974842dd6efb20456b6585c87979229d5fa4b2c4aed05349e6e6a4cdc9ca29'),
}


def sha(b):
    return hashlib.sha256(b).hexdigest()


def need(ok, reason):
    if not ok:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def body(name):
    path, source, before, after = FILES[name]
    if source is None:
        current = path.read_bytes()
        need(sha(current) == before and current.count(LIMIT_OLD) == 1, 'derive_anchor_' + name)
        data = current.replace(LIMIT_OLD, LIMIT_NEW)
    else:
        data = (REPO / source).read_bytes()
    need(sha(data) == after, 'source_mismatch_' + name)
    return data


def saved(name):
    return HERE / ('BEFORE-' + name)


def write(path, data):
    tmp = path.with_name('.' + path.name + '.coverage-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'wb') as h:
        h.write(data); h.flush(); os.fsync(h.fileno())
    os.chown(tmp, 0, 0); os.chmod(tmp, 0o644); os.replace(tmp, path)


def reload():
    return subprocess.run(['/usr/bin/systemctl', 'daemon-reload'], capture_output=True, text=True, timeout=60).returncode


def mcp(calls):
    """One fresh frontend connection: initialize, tools/list and the given read-only calls."""
    s = socket.socket(socket.AF_UNIX); s.settimeout(90); s.connect('/run/raspberry-mcp/mcp.sock')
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
    rpc(1, 'initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'coverage-verify', 'version': '1'}})
    rpc(None, 'notifications/initialized', {}, notify=True)
    tools = {t['name']: t for t in rpc(2, 'tools/list', {})['result']['tools']}
    out = []
    for n, (name, args) in enumerate(calls):
        reply = rpc(10 + n, 'tools/call', {'name': name, 'arguments': args})
        result = reply.get('result') or {}
        out.append({'error': reply.get('error'), 'is_error': result.get('isError'),
                    'value': result.get('structuredContent') or {}})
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
    return dict(plan, state='applied', daemon_reload=reload())


def verify():
    need(os.geteuid() == 0 and all(saved(n).exists() for n in FILES), 'nothing_applied')
    files = {n: sha(p.read_bytes()) == a for n, (p, _, _, a) in FILES.items()}
    tools, (entities, coverage, cameras, runs, actuator) = mcp([
        ('ha_entities_read', {'host': 'raspberry'}),
        ('ha_states_read', {'host': 'raspberry', 'view': 'coverage', 'page_size': 300}),
        ('ha_states_read', {'host': 'raspberry', 'view': 'coverage', 'domain': 'camera'}),
        ('infrastructure_read', {'host': 'raspberry', 'view': 'automation_runs'}),
        ('ha_states_read', {'host': 'raspberry', 'entity_id': 'switch.lampada_varanda'})])
    c, r = coverage['value'], runs['value']
    raw = json.dumps(c)
    report = {
        'files': files,
        'catalog': {'coverage_view': 'coverage' in json.dumps(tools['ha_states_read']['inputSchema']),
                    'automation_runs_view': 'automation_runs' in json.dumps(tools['infrastructure_read']['inputSchema'])},
        'ha_entities_read': {'state': entities['value'].get('state'), 'error': entities['value'].get('collection_error'),
                             'total': entities['value'].get('total')},
        'coverage': {'state': c.get('state'), 'totals': c.get('totals'), 'withheld_ids': c.get('withheld_ids'),
                     'leaks': [w for w in ('device_tracker.', 'person.', 'access_token', 'token=') if w in raw]},
        'camera': [(i.get('entity_id'), i.get('status'), i.get('reason')) for i in cameras['value'].get('items', [])],
        'automation_runs': {'state': r.get('state'), 'verdicts': [(t['device'], t['verdict']) for run in r.get('runs', []) for t in run['targets']]},
        'actuator_still_readable': (actuator['value'].get('entities') or [{}])[0].get('confirmation')}
    ok = (all(files.values()) and all(report['catalog'].values()) and report['ha_entities_read']['state'] == 'observed'
          and c.get('state') == 'observed' and not report['coverage']['leaks'] and r.get('state') in ('observed', 'partial')
          and report['actuator_still_readable'] is not None)
    return dict(report, state='verified' if ok else 'not_verified')


def rollback():
    need(os.geteuid() == 0 and all(saved(n).exists() for n in FILES), 'nothing_to_roll_back')
    for name, (path, _, before, _) in FILES.items():
        data = saved(name).read_bytes()
        need(sha(data) == before, 'before_image_corrupt_' + name)
        write(path, data)
    return {'state': 'rolled_back', 'daemon_reload': reload(),
            'files': {n: sha(p.read_bytes()) == b for n, (p, _, b, _) in FILES.items()}}


if __name__ == '__main__':
    verb = sys.argv[1]
    need(verb in ('prepare', 'apply', 'verify', 'rollback'), 'verb')
    print(json.dumps({'prepare': prepare, 'apply': apply, 'verify': verify, 'rollback': rollback}[verb](), sort_keys=True))
