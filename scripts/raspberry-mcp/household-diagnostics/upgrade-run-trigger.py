"""Root operator: automation_runs reads the recorded trigger, the durable last-operation record, and no longer calls an open expectation a success
(verbs: prepare, apply, verify, rollback).

Compare-and-swap on the exact installed household-diagnostics broker; the before-image is kept beside this
operator. The socket starts one broker per request, so nothing restarts. Verification is one read-only
infrastructure_read view=automation_runs over a fresh MCP connection. One invocation per verb; no retry.
"""
import hashlib, json, os, socket, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCE = Path('/mnt/data/docker/scripts/raspberry-mcp/household-diagnostics/broker.py')
TARGET = Path('/usr/local/lib/raspberry-household-diagnostics/broker.py')
BEFORE = 'aa4d15625e1164e3662680f9bcdb20a64680756d1fe071281d68a2cdd7309347'
AFTER = 'b7c184377b7c988f1a9119354089168e4cead028a1df1d1591340a8ad65f1c59'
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
    tmp = TARGET.with_name('.broker.py.run-trigger-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'wb') as h:
        h.write(body); h.flush(); os.fsync(h.fileno())
    os.chown(tmp, 0, 0); os.chmod(tmp, 0o644); os.replace(tmp, TARGET)


def read_runs():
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
    rpc(1, 'initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'run-trigger-verify', 'version': '1'}})
    rpc(None, 'notifications/initialized', {}, notify=True)
    out = (rpc(2, 'tools/call', {'name': 'infrastructure_read', 'arguments': {'host': 'raspberry', 'view': 'automation_runs'}})
           .get('result') or {}).get('structuredContent') or {}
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
    out = read_runs()
    run = (out.get('runs') or [{}])[0]
    ok = sha(TARGET.read_bytes()) == AFTER and out.get('state') in ('observed', 'partial', 'empty') and (
        out.get('state') == 'empty' or ('flow_outcome' in run and 'trigger_reason' in run))
    return {'state': 'verified' if ok else 'not_verified', 'view_state': out.get('state'),
            'trigger': run.get('trigger'), 'trigger_reason': run.get('trigger_reason'), 'flow_outcome': run.get('flow_outcome'),
            'disagrees': run.get('flow_confirmation_disagrees_with_device_evidence'),
            'verdicts': [(t.get('device'), t.get('verdict')) for t in run.get('targets', [])]}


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
