"""Root operator: deny the Zigbee join window to ha_service_call (verbs: prepare, apply, verify, rollback).

Owner decision 05/12/2026: Eva may not open the Zigbee2MQTT join window (switch.zigbee2mqtt_bridge_permit_join);
the SMLIGHT update switch stays controllable. Compare-and-swap on the exact installed broker bytes; the
before-image is kept beside this operator. The socket starts one broker per request, so nothing restarts.
Verification only reads: ha_entities_read must hide the entity and the coverage view must report
control_denied_entity. It never calls the service. One invocation per verb; no retry.
"""
import hashlib, json, os, socket, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCE = Path('/mnt/data/docker/scripts/raspberry-mcp/ha-lights/broker.py')
TARGET = Path('/usr/local/lib/raspberry-ha-lights/broker.py')
BEFORE = '717804f8f5710cc8551da3b28ea43fd658958a1d4480bf75695e98977ff91871'
AFTER = '54831be484c60c2b54898fe8cecc0d15b336f51e621baa58d75420e3f20ba0ef'
ENTITY = 'switch.zigbee2mqtt_bridge_permit_join'
SAVED = HERE / 'BEFORE-broker.py'


def sha(b):
    return hashlib.sha256(b).hexdigest()


def need(ok, reason):
    if not ok:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def source():
    body = SOURCE.read_bytes()
    need(sha(body) == AFTER, 'source_mismatch')
    return body


def write(body):
    tmp = TARGET.with_name('.broker.py.permit-join-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'wb') as h:
        h.write(body); h.flush(); os.fsync(h.fileno())
    os.chown(tmp, 0, 0); os.chmod(tmp, 0o644); os.replace(tmp, TARGET)


def mcp(calls):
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
    rpc(1, 'initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'permit-join-verify', 'version': '1'}})
    rpc(None, 'notifications/initialized', {}, notify=True)
    out = []
    for n, (name, args) in enumerate(calls):
        result = rpc(10 + n, 'tools/call', {'name': name, 'arguments': args}).get('result') or {}
        out.append(result.get('structuredContent') or {})
    s.close()
    return out


def prepare():
    need(os.geteuid() == 0, 'root_required')
    need(sha(TARGET.read_bytes()) == BEFORE, 'installed_not_expected')
    need(not SAVED.exists(), 'before_image_exists_inspect')
    source()
    return {'state': 'prepared', 'before': BEFORE, 'after': AFTER}


def apply():
    plan = prepare()
    body = source()
    SAVED.write_bytes(TARGET.read_bytes())
    write(body)
    return dict(plan, state='applied')


def verify():
    need(os.geteuid() == 0 and SAVED.exists(), 'nothing_applied')
    switches, coverage = mcp([('ha_entities_read', {'host': 'raspberry', 'domain': 'switch', 'page_size': 200}),
                              ('ha_states_read', {'host': 'raspberry', 'view': 'coverage', 'domain': 'switch', 'page_size': 300})])
    listed = [r.get('entity_id') for r in switches.get('entities', [])]
    row = [(i.get('read_path'), i.get('reason')) for i in coverage.get('items', []) if i.get('entity_id') == ENTITY]
    smlight = [e for e in listed if e and 'slzb' in e or (e and 'smlight' in e)]
    ok = (sha(TARGET.read_bytes()) == AFTER and switches.get('state') == 'observed' and ENTITY not in listed
          and row == [('none', 'control_denied_entity')])
    return {'state': 'verified' if ok else 'not_verified', 'installed_matches': sha(TARGET.read_bytes()) == AFTER,
            'listing_state': switches.get('state'), 'switches_listed': len(listed), 'permit_join_listed': ENTITY in listed,
            'coverage_row': row, 'smlight_switches_still_listed': smlight}


def rollback():
    need(os.geteuid() == 0 and SAVED.exists(), 'nothing_to_roll_back')
    body = SAVED.read_bytes()
    need(sha(body) == BEFORE, 'before_image_corrupt')
    write(body)
    return {'state': 'rolled_back', 'installed_matches_before': sha(TARGET.read_bytes()) == BEFORE}


if __name__ == '__main__':
    verb = sys.argv[1]
    need(verb in ('prepare', 'apply', 'verify', 'rollback'), 'verb')
    print(json.dumps({'prepare': prepare, 'apply': apply, 'verify': verify, 'rollback': rollback}[verb](), sort_keys=True))
