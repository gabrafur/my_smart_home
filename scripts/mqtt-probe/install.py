"""Root operator: isolated MQTT functional probe (verbs: prepare, apply, upgrade, verify, rollback). Owner authorization 05/12/2026.

apply: own Mosquitto user (PBKDF2-SHA512 line appended to the password file; the password goes only to a root
0600 credential), an ACL that keeps the shared household user's previous access and confines the probe user to
raspberry-mcp/probe/#, a reload signal (SIGHUP, no restart), the probe units and one first run. If Mosquitto is not
running after the reload the before-images are restored at once and the reload is signalled again (compensation,
not a retry). Before-images stay beside this operator. One invocation per verb.
"""
import base64, hashlib, json, os, re, secrets, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = Path('/mnt/data/docker/scripts/mqtt-probe')
CONF_DIR = Path('/mnt/data/docker/mosquitto/config')
CONF, PASSWD, ACL = CONF_DIR / 'mosquitto.conf', CONF_DIR / 'password.txt', CONF_DIR / 'acl.txt'
ACL_LINE = b'acl_file /mosquitto/config/acl.txt\n'
HOUSEHOLD = b'@MQTT_HOUSEHOLD_USER@'
USER = 'raspberry_mcp_probe'
CRED_DIR = Path('/etc/raspberry-mqtt-probe')
LIB = Path('/usr/local/lib/raspberry-mqtt-probe')
UNITS = Path('/etc/systemd/system')
RESULT = Path('/run/raspberry-mqtt-probe/result.json')


def need(ok, reason):
    if not ok:
        raise SystemExit(json.dumps({'state': 'refused', 'reason': reason}))


def run(*args, timeout=60):
    return subprocess.run(list(args), capture_output=True, text=True, timeout=timeout)


def lan_ip():
    for line in Path('/mnt/data/docker/.env').read_text().splitlines():
        if line.startswith('HOST_LAN_IP='):
            value = line.split('=', 1)[1].strip().strip('"\'')
            need(re.fullmatch(r'(\d{1,3}\.){3}\d{1,3}', value) is not None, 'lan_ip_invalid')
            return value
    raise SystemExit(json.dumps({'state': 'refused', 'reason': 'lan_ip_missing'}))


def mqtt_subnet():
    network = run('docker', 'inspect', '-f', '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}', 'mosquitto').stdout.split()
    need(len(network) == 1, 'mosquitto_network_ambiguous')
    subnet = run('docker', 'network', 'inspect', network[0], '-f', '{{range .IPAM.Config}}{{.Subnet}} {{end}}').stdout.split()
    need(len(subnet) == 1 and re.fullmatch(r'(\d{1,3}\.){3}\d{1,3}/\d{1,2}', subnet[0]) is not None, 'mosquitto_subnet_invalid')
    return subnet[0]


def install_probe():
    ip, subnet = lan_ip(), mqtt_subnet()
    LIB.mkdir(mode=0o755, exist_ok=True)
    write_as(LIB / 'probe.py', (REPO / 'probe.py').read_bytes(), 0, 0, 0o644)
    for name in ('raspberry-mqtt-probe.service', 'raspberry-mqtt-probe.timer'):
        body = (REPO / name).read_bytes().replace(b'@HOST_LAN_IP@', ip.encode()).replace(b'@MQTT_SUBNET@', subnet.encode())
        write_as(UNITS / name, body, 0, 0, 0o644)
    return run('systemctl', 'daemon-reload').returncode


def users():
    return [line.split(':', 1)[0] for line in PASSWD.read_text().splitlines() if line.strip()]


def mosquitto_running():
    r = run('docker', 'inspect', '-f', '{{.State.Running}} {{.State.StartedAt}}', 'mosquitto')
    return r.stdout.strip()


def write_as(path, data, uid, gid, mode):
    tmp = path.with_name('.' + path.name + '.mqtt-probe-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, 'wb') as h:
        h.write(data); h.flush(); os.fsync(h.fileno())
    os.chown(tmp, uid, gid); os.chmod(tmp, mode); os.replace(tmp, path)


def hashed(password):
    salt = secrets.token_bytes(64)
    digest = hashlib.pbkdf2_hmac('sha512', password.encode(), salt, 1000)
    return '$7$1000$%s$%s' % (base64.b64encode(salt).decode(), base64.b64encode(digest).decode())


def prepare():
    need(os.geteuid() == 0, 'root_required')
    # Exactly one pre-existing broker account (the shared household user); its name is read here, never tracked.
    need(len(users()) == 1 and users()[0] != USER, 'unexpected_mqtt_users')
    need(ACL_LINE not in CONF.read_bytes() and b'acl_file' not in CONF.read_bytes() and not ACL.exists(), 'acl_already_present')
    need(not (HERE / 'BEFORE-mosquitto.conf').exists(), 'before_image_exists_inspect')
    need(not (UNITS / 'raspberry-mqtt-probe.service').exists(), 'units_already_present')
    need(mosquitto_running().startswith('true'), 'mosquitto_not_running')
    lan_ip()
    return {'state': 'prepared', 'mosquitto': mosquitto_running().split()[1]}


def render_acl(template, household):
    need(template.count(HOUSEHOLD) == 1 and re.fullmatch(r'[A-Za-z0-9_.-]{1,64}', household or ''), 'acl_template_or_user_invalid')
    return template.replace(HOUSEHOLD, household.encode())


def restore_broker():
    st = CONF.stat()
    write_as(CONF, (HERE / 'BEFORE-mosquitto.conf').read_bytes(), st.st_uid, st.st_gid, 0o644)
    write_as(PASSWD, (HERE / 'BEFORE-password.txt').read_bytes(), st.st_uid, st.st_gid, 0o600)
    if ACL.exists():
        ACL.unlink()
    return run('docker', 'kill', '-s', 'HUP', 'mosquitto').returncode


def apply():
    plan = prepare()
    ip = lan_ip()
    st = CONF.stat()
    shutil.copy2(CONF, HERE / 'BEFORE-mosquitto.conf'); shutil.copy2(PASSWD, HERE / 'BEFORE-password.txt')
    os.chmod(HERE / 'BEFORE-password.txt', 0o600)
    password = secrets.token_urlsafe(32)
    CRED_DIR.mkdir(mode=0o700, exist_ok=True); os.chmod(CRED_DIR, 0o700)
    write_as(CRED_DIR / 'credential', ('%s:%s\n' % (USER, password)).encode(), 0, 0, 0o600)
    reload_units = install_probe()
    before = mosquitto_running()
    write_as(ACL, render_acl((REPO / 'acl.txt').read_bytes(), users()[0]), st.st_uid, st.st_gid, 0o600)
    write_as(PASSWD, PASSWD.read_bytes().rstrip(b'\n') + b'\n' + ('%s:%s\n' % (USER, hashed(password))).encode(), st.st_uid, st.st_gid, 0o600)
    write_as(CONF, CONF.read_bytes().rstrip(b'\n') + b'\n' + ACL_LINE, st.st_uid, st.st_gid, 0o644)
    signalled_at = time.time()
    hup = run('docker', 'kill', '-s', 'HUP', 'mosquitto').returncode
    time.sleep(4)
    after = mosquitto_running()
    logs = run('docker', 'logs', '--since', str(int(signalled_at) - 1), 'mosquitto').stdout + run('docker', 'logs', '--since', str(int(signalled_at) - 1), 'mosquitto').stderr
    broker_ok = after == before and after.startswith('true') and 'Error' not in logs
    if not broker_ok:
        return dict(plan, state='compensated_broker_restored', hup=hup, restore_hup=restore_broker(), broker_after=after,
                    log_errors=[l[:160] for l in logs.splitlines() if 'Error' in l][:5])
    first = run('systemctl', 'start', 'raspberry-mqtt-probe.service', timeout=45)
    enable = run('systemctl', 'enable', '--now', 'raspberry-mqtt-probe.timer').returncode
    result = json.loads(RESULT.read_text()) if RESULT.exists() else None
    return dict(plan, state='applied', daemon_reload=reload_units, hup=hup, broker_same_process=after == before,
                reload_logged='Reloading config' in logs, first_run_exit=first.returncode, timer_enable=enable,
                result={k: (result or {}).get(k) for k in ('state', 'failed_step', 'reason', 'isolation', 'round_trip_ms')})


def upgrade():
    """Reinstall only the probe program and its units from the repository (broker files untouched), then run once."""
    need(os.geteuid() == 0 and (HERE / 'BEFORE-mosquitto.conf').exists() and (CRED_DIR / 'credential').exists(), 'nothing_applied')
    reload_units = install_probe()
    first = run('systemctl', 'start', 'raspberry-mqtt-probe.service', timeout=45)
    result = json.loads(RESULT.read_text()) if RESULT.exists() else {}
    return {'state': 'upgraded', 'daemon_reload': reload_units, 'first_run_exit': first.returncode,
            'result': {k: result.get(k) for k in ('state', 'failed_step', 'reason', 'isolation', 'round_trip_ms')}}


def verify():
    need(os.geteuid() == 0 and (HERE / 'BEFORE-mosquitto.conf').exists(), 'nothing_applied')
    result = json.loads(RESULT.read_text())
    since = '10m'
    z2m = run('docker', 'logs', '--since', since, 'zigbee2mqtt')
    nodered = run('docker', 'logs', '--since', since, 'nodered')
    mqtt_problems = {
        'zigbee2mqtt': len(re.findall(r'(?i)mqtt.*(disconnect|not authori[sz]ed|error)', z2m.stdout + z2m.stderr)),
        'nodered': len(re.findall(r'(?i)(disconnected from broker|connection failed to broker|not authori[sz]ed)', nodered.stdout + nodered.stderr))}
    timer = run('systemctl', 'is-active', 'raspberry-mqtt-probe.timer').stdout.strip()
    ok = (result.get('state') == 'ok' and result.get('isolation') in ('device_topic_refused', 'device_topic_withheld') and timer == 'active'
          and mosquitto_running().startswith('true') and not any(mqtt_problems.values()))
    return {'state': 'verified' if ok else 'not_verified', 'probe': {k: result.get(k) for k in ('state', 'isolation', 'round_trip_ms', 'failed_step', 'reason')},
            'age_seconds': round(time.time() - result.get('observed_at', 0), 1), 'timer': timer,
            'mqtt_problems_last_10m': mqtt_problems, 'acl_present': ACL.exists()}


def rollback():
    need(os.geteuid() == 0 and (HERE / 'BEFORE-mosquitto.conf').exists(), 'nothing_to_roll_back')
    run('systemctl', 'disable', '--now', 'raspberry-mqtt-probe.timer')
    hup = restore_broker()
    for path in (UNITS / 'raspberry-mqtt-probe.service', UNITS / 'raspberry-mqtt-probe.timer', LIB / 'probe.py', CRED_DIR / 'credential'):
        if path.exists():
            path.unlink()
    run('systemctl', 'daemon-reload')
    return {'state': 'rolled_back', 'hup': hup, 'users': users(), 'acl_present': ACL.exists()}


if __name__ == '__main__':
    verb = sys.argv[1]
    need(verb in ('prepare', 'apply', 'upgrade', 'verify', 'rollback'), 'verb')
    print(json.dumps({'prepare': prepare, 'apply': apply, 'upgrade': upgrade, 'verify': verify, 'rollback': rollback}[verb](), sort_keys=True))
