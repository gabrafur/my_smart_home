"""Root operator: ha_states_read v4, Zigbee lights/switches by exact id (verbs: prepare, apply, verify, rollback).

Compare-and-swap on the exact installed v3 bytes of the broker, the MCP route and the broker unit;
the before-images are kept beside this operator for rollback. The unit gains two read-only bind
mounts (Home Assistant entity registry, Zigbee2MQTT database). No service is restarted: the socket
starts one broker instance per request and the frontend loads the route per connection, so only
`systemctl daemon-reload` is needed for the unit template. One invocation per verb; no retry.
"""
import hashlib, json, os, socket, subprocess, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = Path('/mnt/data/docker/scripts/raspberry-mcp/ha-states')
APP = Path('/var/lib/raspberry-mcp/root/app')
SOCK = '/run/raspberry-mcp/ha-states.sock'
# name -> (target, installed v3 sha256, new sha256)
FILES = {
    'broker.py': (Path('/usr/local/lib/raspberry-ha-states/broker.py'),
                  '1558738e8cc7b22a69f5f0a592c0464d5081452fde01acc5ab7464c7c71965f1',
                  '89e76f312c78ea761817c9820b73f729e18f2ed3fdf3496f7461e071926c2d4b'),
    'states-route.mjs': (APP / 'states-route.mjs',
                         '079a27e6612c68d41e5e4d6a9e92417aacf54122bbbfcf0df1775a4d81674dca',
                         'b08a3167f45b7a3e3a4e6a40b907ddbf137e79af6ec8e37a0c6fd90ebad6aba8'),
    'raspberry-ha-states@.service': (Path('/etc/systemd/system/raspberry-ha-states@.service'),
                                     '588f443d1cdcf6f03fbe080b0d8dc6b9e0eee27b9f45c6214ef4dc7893701eef',
                                     '31d384cd3cdf750369c2848619ef1edcc3f9a24f11f831ed9945606704d2be25'),
}
# Read-only acceptance: the four exterior lights and the security floodlight; never the gate relay.
PROBE = ['switch.lampada_varanda', 'switch.lampadas_garagem', 'switch.refletores_jardim',
         'switch.abajour_sala_de_estar', 'switch.refletor_portao_carros']


def sha(b):
    return hashlib.sha256(b).hexdigest()


def need(ok, reason):
    if not ok:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def source(name):
    body = (REPO / name).read_bytes()
    need(sha(body) == FILES[name][2], 'source_mismatch_' + name)
    return body


def saved(name):
    return HERE / ('BEFORE-V3-' + name)


def write(path, body):
    tmp = path.with_name('.' + path.name + '.ha-states-v4-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'wb') as h:
        h.write(body); h.flush(); os.fsync(h.fileno())
    os.chown(tmp, 0, 0); os.chmod(tmp, 0o644); os.replace(tmp, path)


def reload():
    return subprocess.run(['/usr/bin/systemctl', 'daemon-reload'], capture_output=True, text=True, timeout=60).returncode


def ask(arguments):
    s = socket.socket(socket.AF_UNIX); s.settimeout(25); s.connect(SOCK)
    s.sendall(json.dumps({'name': 'ha_states_read', 'arguments': dict(host='raspberry', **arguments)}).encode() + b'\n')
    s.shutdown(socket.SHUT_WR); out = b''
    while True:
        b = s.recv(65536)
        if not b:
            break
        out += b
    return json.loads(out)


def prepare():
    need(os.geteuid() == 0, 'root_required')
    for name, (path, before, _) in FILES.items():
        source(name)
        need(sha(path.read_bytes()) == before, 'installed_not_v3_' + name)
        need(not saved(name).exists(), 'before_image_exists_inspect')
    return {'state': 'prepared', 'files': {n: [b, a] for n, (_, b, a) in FILES.items()}}


def apply():
    plan = prepare()
    for name, (path, _, _) in FILES.items():
        saved(name).write_bytes(path.read_bytes())
    for name, (path, _, _) in FILES.items():
        write(path, source(name))
    return dict(plan, state='applied', daemon_reload=reload())


def verify():
    need(os.geteuid() == 0 and all(saved(n).exists() for n in FILES), 'nothing_applied')
    files = {n: sha(p.read_bytes()) == a for n, (p, _, a) in FILES.items()}
    single = ask({'entity_id': PROBE[0]})
    many = ask({'entity_ids': PROBE})
    refusals = {'domain_switch': ask({'domain': 'switch'}).get('reason'),
                'gate_relay': ask({'entity_id': 'switch.rele_acionador_portao'}).get('reason'),
                'not_zigbee': ask({'entity_id': 'switch.garagem_vehicle_primary_bypass_do_motor_para_iluminacao_de_chegada'}).get('reason')}
    listing = ask({'page_size': 300})
    leaked = [r['entity_id'] for r in listing.get('entities', []) if r['entity_id'].split('.')[0] in ('light', 'switch')]
    keys = ('entity_id', 'state', 'available', 'origin', 'measured_at', 'reported_at', 'age_seconds',
            'device_last_seen_at', 'confirmation', 'confirmation_reason', 'last_changed')
    rows = [{k: r.get(k) for k in keys} for r in many.get('entities', [])]
    ok = (all(files.values()) and single.get('state') == 'observed' and many.get('state') == 'observed'
          and len(rows) == len(PROBE) and all(r['origin'] for r in rows) and not leaked
          and refusals == {'domain_switch': 'parameters_refused', 'gate_relay': 'zigbee_actuator_denied',
                           'not_zigbee': 'entity_not_registered'})
    return {'state': 'verified' if ok else 'not_verified', 'files': files, 'single_state': single.get('state'),
            'rows': rows, 'refusals': refusals, 'listing_state': listing.get('state'), 'listing_actuators': leaked}


def rollback():
    need(os.geteuid() == 0 and all(saved(n).exists() for n in FILES), 'nothing_to_roll_back')
    for name, (path, before, _) in FILES.items():
        body = saved(name).read_bytes()
        need(sha(body) == before, 'before_image_corrupt_' + name)
        write(path, body)
    return {'state': 'rolled_back_to_v3', 'daemon_reload': reload(),
            'files': {n: sha(p.read_bytes()) == b for n, (p, b, _) in FILES.items()}}


if __name__ == '__main__':
    verb = sys.argv[1]
    need(verb in ('prepare', 'apply', 'verify', 'rollback'), 'verb')
    print(json.dumps({'prepare': prepare, 'apply': apply, 'verify': verify, 'rollback': rollback}[verb](), sort_keys=True))
