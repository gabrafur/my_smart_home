"""Root operator: collector recovery broker, incident ledger timer and the collector_recovery route
(verbs: prepare, apply, verify, rollback).

- New files (broker, socket, per-connection service, observe service and timer) are written only if absent.
- infrastructure-observation.mjs is replaced by compare-and-swap on its exact installed bytes; the before-image is
  kept beside this operator. The frontend loads routes per connection: no service restart.
- apply enables the socket and the observe timer (observation only). verify reads status, household status and a
  plan on a fresh collector, which must be refused without any effect; it never applies a recovery.
One invocation per verb; no retry.
"""
import hashlib, json, os, socket, subprocess, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = Path('/mnt/data/docker/scripts/raspberry-mcp')
UNITS = Path('/etc/systemd/system')
LIB = Path('/usr/local/lib/raspberry-collector-recovery')
NEW = {
    'broker.py': (LIB / 'broker.py', 'collector-recovery/broker.py',
                  'a18bf9c9fdc12ff4d631da9b259fbefe31011ed4117c7f7f4b222be60ff51a99'),
    'raspberry-collector-recovery.socket': (UNITS / 'raspberry-collector-recovery.socket', 'collector-recovery/raspberry-collector-recovery.socket',
                                            'ab8cbe171c1355c7c30d95e180b25877163828da4ef4ed041b56cea119fbfe54'),
    'raspberry-collector-recovery@.service': (UNITS / 'raspberry-collector-recovery@.service', 'collector-recovery/raspberry-collector-recovery@.service',
                                              'd2378a5f81978da14ed55e8695c7e1c7c07b64f1006f069f25ebfe24f2875d18'),
    'raspberry-collector-incidents.service': (UNITS / 'raspberry-collector-incidents.service', 'collector-recovery/raspberry-collector-incidents.service',
                                              'd8e74b8fd5365d8d918e07c92eaf8f94c8807e42dae1374523c756cafc785f33'),
    'raspberry-collector-incidents.timer': (UNITS / 'raspberry-collector-incidents.timer', 'collector-recovery/raspberry-collector-incidents.timer',
                                            '560715747982ab8634447f85daad3f24dc1b4ca4f52232d0a093fad60f5f6fe7'),
}
ROUTE = (Path('/var/lib/raspberry-mcp/root/app/infrastructure-observation.mjs'), 'ha-states/infrastructure-observation.mjs',
         '723dc9a8cff3b21c7af3dd8860f39b69fca02df1fe0c66d57a8bdfe0d2c06149',
         '5d7681970f293773f39c2527653cd8df0585c90757e83142cfbd32f176bbe19a')
SAVED = HERE / 'BEFORE-infrastructure-observation.mjs'
ENABLE = ['raspberry-collector-recovery.socket', 'raspberry-collector-incidents.timer']
SOCK = '/run/raspberry-mcp/collector-recovery.sock'


def sha(b):
    return hashlib.sha256(b).hexdigest()


def need(ok, reason):
    if not ok:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def source(rel, digest):
    data = (REPO / rel).read_bytes()
    need(sha(data) == digest, 'source_mismatch_' + rel)
    return data


def write(path, data):
    tmp = path.with_name('.' + path.name + '.collector-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'wb') as h:
        h.write(data); h.flush(); os.fsync(h.fileno())
    os.chown(tmp, 0, 0); os.chmod(tmp, 0o644); os.replace(tmp, path)


def systemctl(*args):
    p = subprocess.run(['/usr/bin/systemctl', *args], capture_output=True, text=True, timeout=60)
    return {'args': list(args), 'rc': p.returncode, 'stderr': p.stderr[-300:]}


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
    rpc(1, 'initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'collector-verify', 'version': '1'}})
    rpc(None, 'notifications/initialized', {}, notify=True)
    tools = {t['name']: t for t in rpc(2, 'tools/list', {})['result']['tools']}
    out = []
    for n, (name, args) in enumerate(calls):
        reply = rpc(10 + n, 'tools/call', {'name': name, 'arguments': args})
        result = reply.get('result') or {}
        text = (result.get('content') or [{}])[0].get('text')
        out.append({'error': reply.get('error'), 'is_error': result.get('isError'), 'text': text if result.get('isError') else None,
                    'value': result.get('structuredContent') or {}})
    s.close()
    return tools, out


def prepare():
    need(os.geteuid() == 0, 'root_required')
    for name, (path, rel, digest) in NEW.items():
        need(not path.exists(), 'target_exists_inspect_' + name)
        source(rel, digest)
    path, rel, before, after = ROUTE
    need(sha(path.read_bytes()) == before, 'route_not_expected')
    need(not SAVED.exists(), 'before_image_exists_inspect')
    source(rel, after)
    return {'state': 'prepared', 'new': sorted(NEW), 'route': [before, after]}


def apply():
    plan = prepare()
    data = {name: source(rel, digest) for name, (_, rel, digest) in NEW.items()}
    path, rel, before, after = ROUTE
    route = source(rel, after)
    SAVED.write_bytes(path.read_bytes())
    LIB.mkdir(mode=0o755, exist_ok=True)
    for name, (target, _, _) in NEW.items():
        write(target, data[name])
    write(path, route)
    steps = [systemctl('daemon-reload')] + [systemctl('enable', '--now', unit) for unit in ENABLE]
    return dict(plan, state='applied' if all(s['rc'] == 0 for s in steps) else 'applied_with_errors', systemctl=steps)


def verify():
    need(os.geteuid() == 0 and SAVED.exists(), 'nothing_applied')
    files = {n: sha(t.read_bytes()) == d for n, (t, _, d) in NEW.items()}
    files['route'] = sha(ROUTE[0].read_bytes()) == ROUTE[3]
    active = {u: subprocess.run(['/usr/bin/systemctl', 'is-active', u], capture_output=True, text=True).stdout.strip() for u in ENABLE}
    tools, (status, house, plan) = mcp([
        ('collector_recovery', {'host': 'raspberry', 'step': 'status'}),
        ('household_status_read', {'host': 'raspberry'}),
        ('collector_recovery', {'host': 'raspberry', 'step': 'plan', 'collector': 'throttling'})])
    st = status['value']
    collectors = {c['collector']: {'evidence': c['evidence'].get('state'), 'age': c['evidence'].get('age_seconds'),
                                   'unit': c.get('unit'), 'timer_active': c.get('timer_active')} for c in st.get('collectors', [])}
    comp = next((c for c in house['value'].get('components', []) if c.get('component') == 'collectors'), {})
    report = {'files': files, 'active': active, 'catalog': 'collector_recovery' in tools,
              'status': {'state': st.get('state'), 'collectors': collectors, 'incidents': st.get('incidents'),
                         'operations': st.get('operations')},
              'household_component': {k: comp.get(k) for k in ('state', 'certainty', 'reasons', 'open_incidents')},
              'plan_on_fresh': {'is_error': plan['is_error'], 'text': plan['text']}}
    ok = (all(files.values()) and set(active.values()) == {'active'} and report['catalog'] and st.get('state') == 'observed'
          and all(c['unit'] and c['unit'].get('active_state') != 'unknown' for c in collectors.values())
          and comp.get('certainty') == 'high'
          and (plan['text'] in ('collector_evidence_fresh_no_recovery_needed', 'no_open_incident') or collectors.get('throttling', {}).get('evidence') != 'fresh'))
    return dict(report, state='verified' if ok else 'not_verified')


def rollback():
    need(os.geteuid() == 0 and SAVED.exists(), 'nothing_to_roll_back')
    steps = [systemctl('disable', '--now', unit) for unit in ENABLE]
    for name, (target, _, digest) in NEW.items():
        if target.exists() and sha(target.read_bytes()) == digest:
            target.unlink()
    data = SAVED.read_bytes()
    need(sha(data) == ROUTE[2], 'before_image_corrupt')
    write(ROUTE[0], data)
    steps.append(systemctl('daemon-reload'))
    return {'state': 'rolled_back', 'systemctl': steps, 'route_restored': sha(ROUTE[0].read_bytes()) == ROUTE[2],
            'ledger_kept': '/var/lib/raspberry-collector-recovery'}


if __name__ == '__main__':
    verb = sys.argv[1]
    need(verb in ('prepare', 'apply', 'verify', 'rollback'), 'verb')
    print(json.dumps({'prepare': prepare, 'apply': apply, 'verify': verify, 'rollback': rollback}[verb](), sort_keys=True))
