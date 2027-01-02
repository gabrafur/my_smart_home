"""Household router broker for the Raspberry MCP, Home Assistant and Node-RED (router_policy_v1).

The only process that talks to the TP-Link router. The admin credential arrives through systemd
LoadCredential and never leaves this process; callers get sanitized views (no MAC, no IP, no Wi-Fi key).

Entry points (one per systemd unit):
  broker.py              one MCP request per socket connection (stdin -> stdout)
  broker.py --collect    timer: refresh the snapshot and write the Home Assistant status file
  broker.py --requests   path unit: run the action requests Home Assistant / Node-RED dropped in a folder

Reads use a shared snapshot (at most CACHE_SECONDS old) so callers do not log in again and again; the router
accepts one admin session at a time, so every session runs under one lock. Actions (reboot, reconnect_wan,
set_channel, block_client, unblock_client, set_guest) are recorded before they are sent, budgeted per action, never
retried automatically and followed by a read-back. MCP actions are two-phase (prepare -> apply with the
returned action_id); Home Assistant / Node-RED requests rely on the confirmation of their own interface.
"""
import contextlib
import datetime
import fcntl
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import time
import urllib.parse
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import mer  # noqa: E402

POLICY = HERE / 'policy.json'
STATE = Path(os.environ.get('STATE_DIRECTORY', '/var/lib/raspberry-router'))
TOOLS = ('router_read', 'router_action')
VIEWS = ('summary', 'clients', 'client', 'radios', 'ports', 'log', 'actions')
ACTIONS = ('reboot', 'reconnect_wan', 'set_channel', 'block_client', 'unblock_client', 'set_guest')
MCP_ACTIONS = ACTIONS[:-1]  # the guest network has an end time kept by Node-RED, so only the house interface opens it
BANDS = {'2g': 1, '5g': 2}
GUEST_BLOCKS = {band: '33|%d,2,0' % layer for band, layer in BANDS.items()}
GUEST_LONGEST = 12 * 3600 + 600  # the longest time the house offers, plus the delay of the request
GUEST_GRACE = 900  # Node-RED turns the network off on time; the collector only steps in this long after the end
WIDTHS = {'auto': 0, '20': 1, '40': 2, '80': 3}
WIDTH_NAMES = {v: k for k, v in WIDTHS.items()}
POWER = {'0': 'min', '1': 'high', '2': 'medium', '3': 'low', '4': 'max'}
LINK_TYPES = {'0': 'dynamic_ip', '1': 'static_ip', '2': 'pppoe', '3': 'l2tp', '4': 'pptp'}
CLIENT_TYPES = {'0': 'wired', '1': '2g', '2': 'guest_2g', '3': '5g', '4': 'guest_5g', '13': 'iot_2g', '14': 'iot_5g'}
PORT_NAMES = {'0': 'lan1', '1': 'lan2', '2': 'lan3', '3': 'lan4', '4': 'wan'}
PORT_MODES = {'1': (10, 'full'), '2': (10, 'half'), '3': (100, 'full'), '4': (100, 'half'), '5': (1000, 'full'),
              '6': (1000, 'half'), '7': (500, 'full'), '8': (500, 'half')}
CACHE_SECONDS = 60
PENDING_SECONDS = 600
LEDGER_KEEP = 30 * 86400
EVENTS_KEEP = 7 * 86400
MAC = re.compile(r'(?i)\b[0-9a-f]{2}(?:[-:][0-9a-f]{2}){5}\b')
IPV4 = re.compile(r'\b(?:\d{1,3}\.){3}\d{1,3}\b')
CLIENT_ID = re.compile(r'c[0-9a-f]{12}')
ACTION_ID = re.compile(r'a[0-9a-f]{24}')
REQUEST_ID = re.compile(r'[a-z0-9][a-z0-9_-]{7,63}')
SEARCH = re.compile(r'[A-Za-z0-9_ .À-ÿ-]{1,40}')
CORE_BLOCKS = ['0|1,0,0', '22|1,0,0', '23|1,0,0', '27|1,0,0', '32|1,0,0', '32|2,0,0', '33|1,1,0', '33|2,1,0',
               '54|1,0,0', '58|1,0,0', '60|1,0,0', '13|1,0,0']
EXTRA_BLOCKS = ['33|1,2,0', '33|2,2,0', '33|1,9,0', '33|2,9,0']
LOG_BLOCKS = ['2|1,0,0']


class Refused(Exception):
    pass


def need(ok, reason):
    if not ok:
        raise Refused(reason)


def iso(ts):
    return None if ts is None else datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).isoformat(timespec='seconds')


def to_int(value):
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


# ---------------------------------------------------------------- policy, credentials, state files

def load_policy(path=POLICY):
    policy = json.loads(Path(path).read_text())
    need(type(policy) is dict and policy.get('schema') == 'router_policy_v1', 'policy_schema')
    need(type(policy.get('enabled')) is bool and type(policy.get('revoked')) is bool, 'policy_flags')
    need(type(policy.get('router_url')) is str and re.fullmatch(r'https://[0-9.]{7,15}', policy['router_url']), 'policy_router_url')
    need(type(policy.get('protected_names')) is list and all(type(n) is str for n in policy['protected_names']), 'policy_protected')
    limits = policy.get('limits')
    need(type(limits) is dict and set(limits) == set(ACTIONS), 'policy_limits')
    for row in limits.values():
        need(type(row) is dict and set(row) == {'per_24h', 'spacing_seconds'}
             and all(type(v) is int and 0 < v <= 86400 for v in row.values()), 'policy_limit_values')
    ha = policy.get('home_assistant')
    need(type(ha) is dict and set(ha) == {'status_dir', 'requests_dir'}
         and all(type(v) is str and v.startswith('/') for v in ha.values()), 'policy_home_assistant')
    return policy


def read_credentials():
    folder = os.environ.get('CREDENTIALS_DIRECTORY')
    need(folder, 'credential_unavailable')
    values = []
    for name in ('router-user', 'router-password'):
        with open(os.path.join(folder, name), 'rb') as handle:
            value = handle.read(257).strip().decode('utf-8')
        need(0 < len(value) <= 256, 'credential_invalid')
        values.append(value)
    return values


class Store:
    """JSON files under the state directory; every read-modify-write happens under the session lock."""

    def __init__(self, folder=STATE):
        self.folder = Path(folder)

    def path(self, name):
        return self.folder / name

    def load(self, name, default):
        try:
            return json.loads(self.path(name).read_text())
        except (FileNotFoundError, ValueError):
            return default

    def save(self, name, value):
        target = self.path(name)
        tmp = target.with_name('.' + target.name + '.tmp')
        with open(tmp, 'w') as handle:
            json.dump(value, handle, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, target)

    def key(self):
        path = self.path('pseudonym.key')
        try:
            return path.read_bytes()
        except FileNotFoundError:
            value = secrets.token_bytes(32)
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'wb') as handle:
                handle.write(value)
            return value


class Lock:
    """One router session at a time across the socket broker, the collector and the request runner."""

    def __init__(self, store, wait=25):
        self.path, self.wait = store.path('session.lock'), wait

    def __enter__(self):
        self.fd = os.open(self.path, os.O_RDONLY | os.O_CREAT, 0o600)  # reading is enough to hold it, also where nothing may be written
        deadline = time.monotonic() + self.wait
        while True:
            try:
                fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return self
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    os.close(self.fd)
                    raise Refused('router_session_busy_local')
                time.sleep(0.25)

    def __exit__(self, *exc):
        fcntl.flock(self.fd, fcntl.LOCK_UN)
        os.close(self.fd)


# ---------------------------------------------------------------- parsing the router snapshot

def client_id(key, mac):
    return 'c' + hmac.new(key, mac.upper().replace(':', '-').encode(), hashlib.sha256).hexdigest()[:12]


def random_mac(mac):
    """Locally administered (randomized) address: the device may change it, so identity is uncertain."""
    try:
        return bool(int(mac[1], 16) & 2)
    except (IndexError, ValueError):
        return True


def own_macs():
    out = set()
    for iface in Path('/sys/class/net').glob('*/address'):
        try:
            out.add(iface.read_text().strip().upper().replace(':', '-'))
        except OSError:
            pass
    return out


def parse_snapshot(blocks, auto_channels, key, now):
    """Router blocks -> internal snapshot. MAC addresses stay internal (needed to block/unblock)."""
    dev = mer.fields(blocks.get('0|1,0,0', []))
    link = mer.fields(blocks.get('22|1,0,0', []))
    status = mer.fields(blocks.get('23|1,0,0', []))
    dial = mer.fields(blocks.get('27|1,0,0', []))
    uptime = to_int(status.get('upTime'))
    wan = {'connected': {'1': True, '0': False}.get(status.get('status')),
           'link_type': LINK_TYPES.get(link.get('linkType'), 'unknown'),
           'uptime_seconds': None if uptime is None else uptime // 100,
           'rx_rate_raw': to_int(status.get('inRates')), 'tx_rate_raw': to_int(status.get('outRates')),
           'rate_unit_verified': False,
           'rx_packets': to_int(status.get('inPkts')), 'tx_packets': to_int(status.get('outPkts')),
           'pppoe_dial_mode': dial.get('dialMode'), 'pppoe_failed_dials': to_int(dial.get('ncTimes'))}
    radios = {}
    for band, layer in BANDS.items():
        basic = mer.fields(blocks.get('32|%d,0,0' % layer, []))
        main = mer.fields(blocks.get('33|%d,1,0' % layer, []))
        guest = mer.fields(blocks.get('33|%d,2,0' % layer, []))
        iot = mer.fields(blocks.get('33|%d,9,0' % layer, []))
        configured = to_int(basic.get('uChannel'))
        radios[band] = {
            'enabled': main.get('bEnable') == '1' and basic.get('bEnabled', '1') == '1',
            'ssid': main.get('cSsid'),
            'channel_configured': 'auto' if configured == 0 else configured,
            'channel_in_use': auto_channels.get(band) if configured == 0 else configured,
            'width_configured': WIDTH_NAMES.get(to_int(basic.get('uChannelWidth')), 'unknown'),
            'mode_code': to_int(basic.get('uBgnMode')),
            'power': POWER.get(basic.get('uPower'), 'unknown'),
            'mu_mimo': main.get('bMumimo') == '1' if 'bMumimo' in main else None,
            'guest_enabled': {'0': False, '1': True}.get(guest.get('bEnable')),
            'iot_enabled': iot.get('bEnable') == '1' if iot else None,
        }
    smart = mer.fields(blocks.get('54|1,0,0', []))
    access = mer.fields(blocks.get('58|1,0,0', []))
    ports = []
    for row in mer.table(blocks.get('60|1,0,0', [])):
        name = PORT_NAMES.get(row.get('nameId'))
        if not name:
            continue
        speed = PORT_MODES.get(row.get('mode'))
        link_up = {'0': False, '1': True}.get(row.get('alive'))
        ports.append({'port': name, 'link': link_up,
                      'speed_mbps': speed[0] if speed and link_up else None,
                      'duplex': speed[1] if speed and link_up else None})
    ports.sort(key=lambda p: ['wan', 'lan1', 'lan2', 'lan3', 'lan4'].index(p['port']))
    clients = []
    for row in mer.table(blocks.get('13|1,0,0', [])):
        mac = (row.get('mac') or '').upper()
        if not MAC.fullmatch(mac) or mac == '00-00-00-00-00-00':
            continue
        online = row.get('online') == '1'
        band = CLIENT_TYPES.get(row.get('type'), 'unknown') if online else None
        rssi = to_int(row.get('aveRssi'))
        clients.append({
            'mac': mac, 'id': client_id(key, mac), 'name': (row.get('name') or '')[:64] or None,
            'online': online, 'band': band, 'blocked': row.get('blocked') == '1',
            # aveRssi is the router's raw average (higher = stronger, unit undocumented; observed 21-63), not dBm.
            'signal': rssi if online and band not in ('wired', None) and rssi not in (None, 0) else None,
            'tx_rate_mbps': to_int(row.get('txRate')) if online and band != 'wired' else None,
            'rx_rate_mbps': to_int(row.get('rxRate')) if online and band != 'wired' else None,
            'connected_seconds': to_int(row.get('duration')) * 60 if online and to_int(row.get('duration')) is not None else None,  # minutes
            'tx_packets': to_int(row.get('txPkt')), 'rx_packets': to_int(row.get('rxPkt')),
            'identity_uncertain': random_mac(mac),
        })
    return {'observed_at': now, 'firmware': dev.get('softVer'), 'hardware': dev.get('hardVer'), 'wan': wan,
            'radios': radios, 'smart_connect': smart.get('enable') == '1' if smart else None,
            'access_control': {'enabled': access.get('ctrlEnable') == '1', 'mode': 'white' if access.get('isWhiteList') == '1' else 'black'}
            if access else None, 'ports': ports, 'clients': clients}


def parse_log(blocks):
    """Last router log lines with addresses masked; times are relative to the router's boot."""
    rows = mer.table(blocks.get('2|1,0,0', []))
    out = []
    for row in rows[-50:]:
        msg = urllib.parse.unquote(row.get('msg') or '')
        msg = IPV4.sub('[ip]', MAC.sub('[mac]', msg))[:160]
        out.append({'since_boot': '%sd %sh %sm %ss' % (row.get('days', '?'), row.get('hours', '?'), row.get('mins', '?'), row.get('secs', '?')),
                    'level': to_int(row.get('level')), 'message': msg})
    return out


# ---------------------------------------------------------------- registry of clients (first/last seen, drops)

def update_registry(store, snapshot):
    reg = store.load('registry.json', {})
    now = snapshot['observed_at']
    for c in snapshot['clients']:
        row = reg.get(c['id'])
        if row is None:
            row = reg[c['id']] = {'mac': c['mac'], 'first_seen': now, 'last_seen': None, 'online': None,
                                  'events': [], 'names': []}
            row['new_reason'] = 'random_address_new_identity' if c['identity_uncertain'] else 'first_time_seen'
        if c['name'] and c['name'] not in row['names']:
            row['names'] = (row['names'] + [c['name']])[-3:]
        if c['online']:
            row['last_seen'] = now
        if row['online'] is not None and row['online'] != c['online']:
            row['events'].append([now, 'online' if c['online'] else 'offline'])
        row['online'] = c['online']
        row['blocked'] = c['blocked']
        row['events'] = [e for e in row['events'] if now - e[0] <= EVENTS_KEEP]
    store.save('registry.json', reg)
    return reg


def classify(row, now):
    """known / new / returning, with the reason a client counts as new."""
    if now - row['first_seen'] < 86400:
        return 'new', row.get('new_reason', 'first_time_seen')
    offline = [e[0] for e in row['events'] if e[1] == 'offline']
    if row.get('online') and offline and now - offline[-1] < 86400:
        return 'returning', 'reconnected_known_device'
    return 'known', None


# ---------------------------------------------------------------- collection (login -> reads -> logout)

class Router:
    def __init__(self, policy, credentials, session_factory=None):
        self.policy, self.credentials = policy, credentials
        self.session_factory = session_factory or mer.Session

    def session(self):
        user, password = self.credentials
        return self.session_factory(self.policy['router_url'], user, password)


def collect_live(router, store, now, with_log=False):
    key = store.key()
    with router.session() as s:
        blocks = s.read(CORE_BLOCKS)
        for block in EXTRA_BLOCKS:  # one by one: a failed read hides only its own network
            try:
                blocks.update(s.read([block]))
            except mer.RouterError:
                pass
        auto = {}
        for band in BANDS:
            try:
                value = to_int(s.instr('wlan autoChannel %s' % band).split()[0])
                auto[band] = value if value else None
            except (mer.RouterError, IndexError):
                auto[band] = None
        log = None
        if with_log:
            try:
                log = parse_log(s.read(LOG_BLOCKS))
            except mer.RouterError:
                log = None
    snap = parse_snapshot(blocks, auto, key, now)
    snap['log'] = log
    store.save('snapshot.json', snap)
    update_registry(store, snap)
    confirm_reboots(store, snap)
    return snap


def snapshot(router, store, clock, max_age=CACHE_SECONDS, with_log=False):
    """Fresh-enough cached snapshot, or a live collection under the session lock."""
    now = clock()
    cached = store.load('snapshot.json', None)
    fresh = lambda snap, at: snap and not snap.get('stale') and at - snap['observed_at'] <= max_age and (not with_log or snap.get('log') is not None)
    if fresh(cached, now):
        return cached, 'cache', None
    try:
        with Lock(store):
            cached = store.load('snapshot.json', None)  # another caller may have refreshed it meanwhile
            if fresh(cached, clock()):
                return cached, 'cache', None
            return collect_live(router, store, clock(), with_log), 'live', None
    except (Refused, mer.RouterError) as error:
        return cached, 'stale_cache' if cached else 'none', str(error)


# ---------------------------------------------------------------- public views (never MAC or IP)

def public_ports(snap):
    ports = snap['ports']
    reason = None
    if snap['wan']['connected'] is True and any(p['port'] == 'wan' and p['link'] is False for p in ports):
        # A connected WAN refutes an all-down switch table. With a mixed table, only the WAN row is refuted.
        all_down = all(p['link'] is False for p in ports)
        ports = [dict(p, link=None, speed_mbps=None, duplex=None) if all_down or p['port'] == 'wan' else p for p in ports]
        reason = 'router_port_table_conflicts_with_wan'
    known = sum(p['link'] is not None for p in ports)
    state = 'unknown' if not known else ('partial' if known < len(ports) else 'observed')
    if reason is None and state != 'observed':
        reason = 'router_port_status_unreported'
    return {'ports': ports, 'ports_coverage': {'state': state, 'reason': reason}}


def meta(snap, source, error, now):
    observed = snap['observed_at'] if snap else None
    return {'source': source, 'observed_at': iso(observed), 'age_seconds': None if observed is None else max(0, round(now - observed)),
            'available': snap is not None and source in ('live', 'cache'), 'collection_error': error,
            'coverage': ['router_admin_api', 'single_router_no_access_point_data', 'values_at_collection_time']}


def public_client(c, reg, now):
    row = reg.get(c['id'], {})
    status, reason = classify(row, now) if row else ('unknown', None)
    drops = [e[0] for e in row.get('events', []) if e[1] == 'offline']
    return {'client_id': c['id'], 'name': c['name'], 'online': c['online'], 'band': c['band'], 'blocked': c['blocked'],
            'signal': c['signal'], 'signal_basis': 'router_raw_average_higher_is_stronger_unit_undocumented' if c['signal'] is not None else None,
            'tx_rate_mbps': c['tx_rate_mbps'], 'rx_rate_mbps': c['rx_rate_mbps'], 'connected_seconds': c['connected_seconds'],
            'first_seen': iso(row.get('first_seen')), 'last_seen': iso(row.get('last_seen')),
            'status': status, 'new_reason': reason, 'identity_uncertain': c['identity_uncertain'],
            'drops_24h': sum(1 for t in drops if now - t <= 86400), 'drops_7d': len(drops),
            'history_since': iso(min([row.get('first_seen')] + [e[0] for e in row.get('events', [])])) if row else None}


def spent(ledger, action, now):
    """Ledger rows that count against the daily limit. Closing the guest network never does."""
    return [r for r in ledger if r['action'] == action and r['outcome'] != 'refused' and now - r['at'] < 86400
            and not (action == 'set_guest' and r['params'].get('enabled') is False)]


def budgets(policy, ledger, now):
    out = {}
    for action, limit in policy['limits'].items():
        rows = spent(ledger, action, now)
        last = max((r['at'] for r in rows), default=None)
        out[action] = {'remaining_24h': max(0, limit['per_24h'] - len(rows)),
                       'next_allowed_at': iso(last + limit['spacing_seconds']) if last and now - last < limit['spacing_seconds'] else None}
    return out


def public_ledger_row(r):
    return {k: r.get(k) for k in ('id', 'at_iso', 'origin', 'action', 'params', 'outcome', 'readback', 'finished_at_iso', 'note')}


def view(args, policy, router, store, clock):
    name = args.get('view') or 'summary'
    snap, source, error = snapshot(router, store, clock, with_log=name == 'log')
    now = clock()
    base = {'view': name, 'collection': meta(snap, source, error, now)}
    if snap is None:
        return dict(base, state='unknown')
    reg = store.load('registry.json', {})
    clients = snap['clients']
    if name == 'summary':
        online = [c for c in clients if c['online']]
        counts = {}
        for c in online:
            counts[c['band']] = counts.get(c['band'], 0) + 1
        weakest = min((c for c in online if c['signal'] is not None), key=lambda c: c['signal'], default=None)
        new = [c for c in clients if reg.get(c['id']) and classify(reg[c['id']], now)[0] == 'new']
        return dict(base, state='observed', firmware=snap['firmware'], hardware=snap['hardware'], wan=snap['wan'],
                    radios=snap['radios'],
                    smart_connect=snap['smart_connect'], access_control=snap['access_control'],
                    clients={'online': len(online), 'known_total': len(clients), 'by_band': counts,
                                                  'new_24h': len(new), 'blocked': sum(1 for c in clients if c['blocked']),
                                                  'weakest_wifi': None if not weakest else {'client_id': weakest['id'], 'name': weakest['name'], 'signal': weakest['signal']}},
                    note='Wi-Fi clients of the separate access point appear here as wired (the router only sees its cable).',
                    **public_ports(snap))
    if name == 'radios':
        return dict(base, state='observed', radios=snap['radios'], smart_connect=snap['smart_connect'])
    if name == 'ports':
        return dict(base, state='observed', **public_ports(snap))
    if name == 'log':
        return dict(base, state='observed' if snap.get('log') is not None else 'unknown', log=snap.get('log'),
                    time_basis='relative_to_router_boot')
    if name == 'actions':
        ledger = store.load('ledger.json', [])
        return dict(base, state='observed', budgets=budgets(policy, ledger, now),
                    recent=[public_ledger_row(r) for r in ledger[-20:]][::-1])
    rows = [public_client(c, reg, now) for c in clients]
    if name == 'client':
        need(args.get('client_id') and CLIENT_ID.fullmatch(args['client_id']), 'parameters_refused')
        match = [r for r in rows if r['client_id'] == args['client_id']]
        if not match:
            return dict(base, state='refused', reason='client_not_found')
        row = reg.get(args['client_id'], {})
        return dict(base, state='observed', client=match[0],
                    events=[{'at': iso(t), 'event': e} for t, e in row.get('events', [])][-50:])
    band, status, search = args.get('band') or 'all', args.get('status') or 'all', (args.get('search') or '').casefold()
    if band != 'all':
        rows = [r for r in rows if (r['band'] or 'offline') == band or (band == 'offline' and not r['online'])]
    if status != 'all':
        rows = [r for r in rows if r['status'] == status]
    if search:
        rows = [r for r in rows if search in (r['name'] or '').casefold()]
    rows.sort(key=lambda r: (not r['online'], (r['name'] or '~').casefold()))
    offset, size = args.get('offset') or 0, args.get('page_size') or 25
    page = rows[offset:offset + size]
    return dict(base, state='observed', clients=page, total=len(rows), offset=offset,
                next_offset=offset + size if offset + size < len(rows) else None,
                snapshot_id=hashlib.sha256(str(snap['observed_at']).encode()).hexdigest()[:16])


# ---------------------------------------------------------------- actions

def describe_action(action, params, snap):
    if action == 'reboot':
        return 'Reiniciar o roteador: internet e Wi-Fi da casa caem por cerca de 1 a 2 minutos.'
    if action == 'reconnect_wan':
        return 'Derrubar e refazer a conexão PPPoE: a internet cai por alguns segundos; a rede local continua.'
    if action == 'set_guest':
        return ('Ligar a rede de convidados nas duas bandas até %s.' % iso(params['until']) if params['enabled']
                else 'Desligar a rede de convidados nas duas bandas.')
    if action == 'set_channel':
        return 'Mudar o rádio %s para canal %s, largura %s: os aparelhos Wi-Fi dessa banda reconectam em alguns segundos.' % (
            params['band'], params['channel'] or 'automático', params['width'])
    target = next((c for c in snap['clients'] if c['id'] == params['client_id']), None) if snap else None
    name = target['name'] if target else params['client_id']
    if action == 'block_client':
        return 'Bloquear o aparelho "%s" (lista negra do controle de acesso): ele perde a rede até ser desbloqueado.' % name
    return 'Desbloquear o aparelho "%s" (remove da lista negra).' % name


def check_action(action, params, policy, store, snap, now=None):
    """Static validation; returns normalized params. The channel list is checked again live at apply."""
    need(action in ACTIONS, 'action_refused')
    need(type(params) is dict, 'parameters_refused')
    if action in ('reboot', 'reconnect_wan'):
        need(not params, 'parameters_refused')
        return {}
    if action == 'set_guest':
        need(type(params.get('enabled')) is bool and set(params) == ({'enabled', 'until'} if params['enabled'] else {'enabled'}), 'parameters_refused')
        if params['enabled']:  # an open network never starts without its end
            need(type(params['until']) is int and now is not None and now < params['until'] <= now + GUEST_LONGEST, 'guest_end_refused')
        return dict(params)
    if action == 'set_channel':
        need(set(params) == {'band', 'channel', 'width'}, 'parameters_refused')
        need(params['band'] in BANDS and params['width'] in WIDTHS, 'parameters_refused')
        need(type(params['channel']) is int and 0 <= params['channel'] <= 196, 'parameters_refused')
        need(not (params['band'] == '2g' and params['width'] == '80'), 'width_not_supported_on_band')
        return {'band': params['band'], 'channel': params['channel'], 'width': params['width']}
    need(set(params) == {'client_id'} and type(params['client_id']) is str and CLIENT_ID.fullmatch(params['client_id']), 'parameters_refused')
    reg = store.load('registry.json', {})
    row = reg.get(params['client_id'])
    need(row is not None, 'client_not_found')
    if action == 'block_client':
        need(row['mac'] not in own_macs(), 'client_protected')
        names = {n.casefold() for n in policy['protected_names']}
        need(not any(n.casefold() in names for n in row.get('names', [])), 'client_protected')
        need(snap and snap.get('access_control') and snap['access_control']['enabled'] and snap['access_control']['mode'] == 'black',
             'access_control_not_blacklist')
    return {'client_id': params['client_id']}


def budget_ok(policy, ledger, action, now, params=None):
    if action == 'set_guest' and params['enabled'] is False:
        return  # nothing may keep an open network on
    limit = policy['limits'][action]
    rows = spent(ledger, action, now)
    need(len(rows) < limit['per_24h'], 'daily_action_limit')
    need(not rows or now - max(r['at'] for r in rows) >= limit['spacing_seconds'], 'minimum_spacing')


def guest_bands(s):
    """On/off per band; None when that band could not be read."""
    out = {}
    for band, block in GUEST_BLOCKS.items():
        try:
            out[band] = {'0': False, '1': True}.get(mer.fields(s.read([block]).get(block, [])).get('bEnable'))
        except mer.RouterError:
            out[band] = None
    return out


def switch_guest(s, enabled, still_valid=lambda: True):
    """One attempt per band, each on its own. Returns the bands whose write failed or came too late."""
    failed = []
    for band, block in GUEST_BLOCKS.items():
        if not still_valid():
            failed.append(band)
            continue
        try:
            s.write(block, {'bEnable': int(enabled)})
        except mer.RouterError:
            failed.append(band)
    return failed


def execute(action, params, s, store, snap, clock, sleep):
    """Send one action inside an open session and read it back. Returns (outcome, readback, note)."""
    if action == 'reboot':
        s.reboot()
        return 'sent', None, 'confirmed later when the router uptime restarts (router_read view=actions)'
    if action == 'reconnect_wan':
        try:
            s.instr('wan -linkDown')
            sleep(3)
        finally:
            s.instr('wan -linkUp')  # always try to bring the link back
        deadline = clock() + 60
        state = None
        while clock() < deadline:
            sleep(3)
            status = mer.fields(s.read(['23|1,0,0']).get('23|1,0,0', []))
            uptime = to_int(status.get('upTime'))
            state = {'connected': status.get('status') == '1', 'uptime_seconds': None if uptime is None else uptime // 100}
            if state['connected'] and state['uptime_seconds'] is not None and state['uptime_seconds'] < 120:
                return 'confirmed', state, None
        return 'unconfirmed', state, 'the router may still be dialing; read again with router_read view=summary'
    if action == 'set_guest':
        # Only the on/off field: name, open access and isolation stay as the owner set them in the router.
        on = params['enabled']
        in_time = lambda: not on or clock() < params['until']
        if on:
            need(None not in guest_bands(s).values(), 'guest_network_not_supported')
            need(in_time(), 'guest_end_refused')  # the login and the reads take time
        # Until the reading proves otherwise, the collector has a network to close: a crash here leaves nothing open.
        kept = {'until': params.get('until'), 'at': clock(), 'closing': True}
        store.save('guest.json', kept)
        failed = switch_guest(s, on, in_time)
        readback = None
        if not failed:
            sleep(8)
            readback = guest_bands(s)
        if readback and all(v is on for v in readback.values()) and in_time():
            store.save('guest.json', dict(kept, closing=False) if on else None)
            if in_time():
                return 'confirmed', readback, None
            store.save('guest.json', kept)
        note = 'write_failed:' + ','.join(failed) if failed else None
        if on:  # not proved open on both bands and in time: try to close both and tell what each one reads now
            closing = switch_guest(s, False)
            note = ';'.join([note or ('not_on_both_bands' if in_time() else 'end_passed')] + (['close_failed:' + ','.join(closing)] if closing else []))
        if on or failed:
            sleep(8)
            readback = guest_bands(s)
        if on:  # only the reading tells whether it closed; without it the collector keeps trying
            closed = all(v is False for v in readback.values())
            note += ';closed_again' if closed else ';still_open_or_unread'
            if closed:
                store.save('guest.json', None)
        return ('uncertain' if failed else 'unconfirmed'), readback, note
    if action == 'set_channel':
        layer = BANDS[params['band']]
        allowed = {to_int(x) for x in s.instr('wlan channelList %s' % params['band']).split()} - {None}
        need(params['channel'] in allowed, 'channel_not_allowed')
        s.write('32|%d,0,0' % layer, {'uChannel': params['channel'], 'uChannelWidth': WIDTHS[params['width']]})
        sleep(8)
        basic = mer.fields(s.read(['32|%d,0,0' % layer]).get('32|%d,0,0' % layer, []))
        try:
            in_use = to_int(s.instr('wlan autoChannel %s' % params['band']).split()[0])
        except (mer.RouterError, IndexError):
            in_use = None
        readback = {'channel_configured': to_int(basic.get('uChannel')), 'width_configured': WIDTH_NAMES.get(to_int(basic.get('uChannelWidth'))),
                    'channel_in_use': in_use}
        ok = readback['channel_configured'] == params['channel'] and readback['width_configured'] == params['width']
        return ('confirmed' if ok else 'unconfirmed'), readback, None
    mac = store.load('registry.json', {})[params['client_id']]['mac']
    target = next((c for c in snap['clients'] if c['id'] == params['client_id']), None) if snap else None
    if action == 'block_client':
        name = urllib.parse.quote((target or {}).get('name') or 'eva', safe='')
        s.instr('advanced bm -add list:black name:%s mac:%s' % (name, mac))
    else:
        s.instr('advanced bm rule -del list:black mac:%s' % mac)
    sleep(2)
    listed = mac in s.instr('advanced bm -list black').upper().replace(':', '-')
    want = action == 'block_client'
    return ('confirmed' if listed == want else 'unconfirmed'), {'in_blacklist': listed}, None


def trimmed(ledger, now):
    """The last rows, plus every row that still counts against a daily limit: closing many times never frees an opening."""
    counted = {r['id'] for action in ACTIONS for r in spent(ledger, action, now)}
    recent = {r['id'] for r in ledger[-1000:] if now - r['at'] < LEDGER_KEEP}
    return [r for r in ledger if r['id'] in counted | recent]


def run_action(action, params, origin, policy, router, store, clock, sleep, action_id=None):
    """Budget, record intent, send once, read back. Never retried."""
    with Lock(store, wait=40):
        return run_locked(action, params, origin, policy, router, store, clock, sleep, action_id)


def run_locked(action, params, origin, policy, router, store, clock, sleep, action_id=None):
    need(policy['enabled'] and not policy['revoked'], 'router_control_disabled')
    snap = store.load('snapshot.json', None)
    now = clock()
    params = check_action(action, params, policy, store, snap, now)
    ledger = store.load('ledger.json', [])
    budget_ok(policy, ledger, action, now, params)
    row = {'id': action_id or 'a' + secrets.token_hex(12), 'at': now, 'at_iso': iso(now), 'origin': origin,
           'action': action, 'params': params, 'outcome': 'intent_recorded'}
    ledger.append(row)
    store.save('ledger.json', trimmed(ledger, now))
    try:
        with router.session() as s:
            outcome, readback, note = execute(action, params, s, store, snap, clock, sleep)
        if action == 'set_guest' and params['enabled'] and outcome == 'confirmed' and clock() >= params['until']:  # the logout took the last seconds
            outcome, note = 'unconfirmed', 'end_passed'
            store.save('guest.json', {'until': params['until'], 'at': now, 'closing': True})
            with router.session() as s:
                closed, readback, _ = execute(action, {'enabled': False}, s, store, snap, clock, sleep)
            note += ';closed_again' if closed == 'confirmed' else ';still_open_or_unread'
    except Refused as error:
        outcome, readback, note = 'refused', None, str(error)
    except mer.RouterError as error:
        outcome, readback, note = 'uncertain', None, str(error)
    ledger = store.load('ledger.json', [])
    for r in ledger:
        if r['id'] == row['id']:
            r.update(outcome=outcome, readback=readback, note=note, finished_at=clock(), finished_at_iso=iso(clock()))
            row = r
    store.save('ledger.json', ledger)
    if snap:
        store.save('snapshot.json', dict(snap, stale=True))  # the next read logs in again
    return row


def close_expired_guest(policy, router, store, clock, sleep):
    """Last resort of the collector: a closing was not proved, or the kept end is long past.

    Node-RED decides and turns off on time. This only covers a failed closing and Node-RED or Home Assistant being down.
    It runs before the general reading, which a slow router could stretch past the time of the whole collection."""
    with Lock(store, wait=40):  # decide and act under one lock: an opening in between would lose its end
        kept = store.load('guest.json', None)
        if not kept or not kept['closing'] and clock() < kept['until'] + GUEST_GRACE:
            return None
        return run_locked('set_guest', {'enabled': False}, 'guest_end', policy, router, store, clock, sleep)


def forget_closed_guest(store):
    """Turned off in the app of the router: a newer reading with both bands off ends the kept hour."""
    with Lock(store, wait=40):
        kept, snap = store.load('guest.json', None), store.load('snapshot.json', None)
        if kept and snap and not snap.get('stale') and snap['observed_at'] > kept['at'] and all(
                snap['radios'][band]['guest_enabled'] is False for band in BANDS):
            store.save('guest.json', None)


def confirm_reboots(store, snap):
    """A sent reboot is confirmed when the WAN uptime restarted after it was sent."""
    ledger = store.load('ledger.json', [])
    uptime = snap['wan'].get('uptime_seconds')
    changed = False
    for r in ledger:
        if r['action'] == 'reboot' and r['outcome'] == 'sent' and uptime is not None:
            if snap['observed_at'] - uptime >= r['at'] - 5:
                r.update(outcome='confirmed', readback={'wan_uptime_seconds': uptime}, finished_at_iso=iso(snap['observed_at']))
                changed = True
    if changed:
        store.save('ledger.json', ledger)


def action(args, policy, router, store, clock, sleep):
    phase = args.get('phase')
    need(phase in ('prepare', 'apply'), 'parameters_refused')
    pending = {k: v for k, v in store.load('pending.json', {}).items() if clock() - v['at'] < PENDING_SECONDS}
    if phase == 'prepare':
        need(set(args) <= {'host', 'phase', 'action', 'params'} and args.get('action') in MCP_ACTIONS, 'parameters_refused')
        need(policy['enabled'] and not policy['revoked'], 'router_control_disabled')
        snap, source, error = snapshot(router, store, clock)
        params = check_action(args['action'], args.get('params') or {}, policy, store, snap)
        budget_ok(policy, store.load('ledger.json', []), args['action'], clock())
        action_id = 'a' + secrets.token_hex(12)
        pending[action_id] = {'at': clock(), 'action': args['action'], 'params': params}
        store.save('pending.json', pending)
        return {'state': 'prepared', 'action_id': action_id, 'action': args['action'], 'params': params,
                'impact': describe_action(args['action'], params, snap), 'expires_at': iso(clock() + PENDING_SECONDS),
                'next': 'call router_action with phase=apply and this action_id after the owner confirms'}
    need(set(args) == {'host', 'phase', 'action_id'} and type(args['action_id']) is str and ACTION_ID.fullmatch(args['action_id']), 'parameters_refused')
    item = pending.pop(args['action_id'], None)
    store.save('pending.json', pending)
    need(item is not None, 'action_id_unknown_or_expired')
    need(item['action'] in MCP_ACTIONS, 'action_refused')
    row = run_action(item['action'], item['params'], 'mcp', policy, router, store, clock, sleep, action_id=args['action_id'])
    return dict(public_ledger_row(row), state=row['outcome'])


# ---------------------------------------------------------------- entry points

def check_read_args(args):
    need(set(args) <= {'host', 'view', 'client_id', 'band', 'status', 'search', 'offset', 'page_size'}, 'parameters_refused')
    need(args.get('view') is None or args['view'] in VIEWS, 'parameters_refused')
    need(args.get('band') is None or args['band'] in ('all', 'wired', '2g', '5g', 'offline'), 'parameters_refused')
    need(args.get('status') is None or args['status'] in ('all', 'new', 'known', 'returning'), 'parameters_refused')
    need(args.get('search') is None or (type(args['search']) is str and SEARCH.fullmatch(args['search'])), 'parameters_refused')
    need(args.get('offset') is None or (type(args['offset']) is int and 0 <= args['offset'] <= 1000), 'parameters_refused')
    need(args.get('page_size') is None or (type(args['page_size']) is int and 1 <= args['page_size'] <= 50), 'parameters_refused')


def handle(request, policy, router, store, clock=time.time, sleep=time.sleep):
    base = {'source': 'fixed_router_broker', 'observed_at': iso(clock()), 'automatic_retry': False}
    try:
        need(type(request) is dict and set(request) == {'name', 'arguments'} and request['name'] in TOOLS, 'request_refused')
        args = request['arguments']
        need(type(args) is dict and args.get('host') == 'raspberry', 'parameters_refused')
        if request['name'] == 'router_read':
            check_read_args(args)
            need(not policy['revoked'], 'router_reading_disabled')
            return dict(base, **view(args, policy, router, store, clock))
        return dict(base, **action(args, policy, router, store, clock, sleep))
    except Refused as error:
        return dict(base, state='refused', reason=str(error))


def write_status(policy, store, clock):
    """Home Assistant status file: the public views, written atomically for the command_line sensors."""
    snap = store.load('snapshot.json', None)
    now = clock()
    reg = store.load('registry.json', {})
    ledger = store.load('ledger.json', [])
    out = {'schema': 'router_status_v1', 'written_at': iso(now), 'observed_at': iso(snap['observed_at']) if snap else None,
           'available': bool(snap and now - snap['observed_at'] < 900)}
    if snap:
        out.update(firmware=snap['firmware'], wan=snap['wan'], radios=snap['radios'],
                   access_control=snap['access_control'],
                   clients=[public_client(c, reg, now) for c in snap['clients']],
                   guest_until=iso(None if (kept := store.load('guest.json', None) or {}).get('closing', True) else kept['until']),
                   budgets=budgets(policy, ledger, now), recent_actions=[public_ledger_row(r) for r in ledger[-10:]][::-1],
                   **public_ports(snap))
    folder = Path(policy['home_assistant']['status_dir'])
    tmp = folder / '.snapshot.json.tmp'
    tmp.write_text(json.dumps(out, sort_keys=True, ensure_ascii=False))
    os.chmod(tmp, 0o640)
    os.replace(tmp, folder / 'snapshot.json')


def run_requests(policy, router, store, clock, sleep):
    """Action requests from Home Assistant / Node-RED (one JSON file each); results go next to the status file."""
    folder = Path(policy['home_assistant']['requests_dir'])
    results = Path(policy['home_assistant']['status_dir']) / 'results'
    results.mkdir(exist_ok=True)
    done = 0
    def order(path):  # as asked, whoever asked: turning off after turning on must stay last
        try:
            return path.stat().st_mtime_ns, path.name
        except OSError:
            return 0, path.name

    for path in sorted(folder.iterdir(), key=order)[:20]:
        try:
            raw = path.read_bytes()[:4097] if path.suffix == '.json' and path.is_file() else None
            path.unlink()  # anything left in the folder would retrigger the path unit
        except OSError:
            continue
        if raw is None:
            continue
        rid = path.stem if REQUEST_ID.fullmatch(path.stem) else None
        try:
            need(rid, 'request_id_refused')
            req = json.loads(raw)
            need(type(req) is dict and set(req) <= {'action', 'params', 'origin'} and req.get('origin') in ('home_assistant', 'nodered'), 'request_refused')
            row = run_action(req.get('action'), req.get('params') or {}, req['origin'], policy, router, store, clock, sleep)
            result = public_ledger_row(row)
        except (Refused, ValueError) as error:
            result = {'outcome': 'refused', 'note': str(error) if isinstance(error, Refused) else 'request_invalid'}
        if rid:
            (results / (rid + '.json')).write_text(json.dumps(dict(result, request_id=rid, written_at=iso(clock())), sort_keys=True))
        done += 1
    for old in results.glob('*.json'):
        if time.time() - old.stat().st_mtime > 86400:  # file age uses the real clock
            old.unlink()
    return done


def collect(policy, router, store, clock, sleep):
    closed = None
    with contextlib.suppress(Refused):  # busy or disabled: the next collection tries again
        closed = close_expired_guest(policy, router, store, clock, sleep)
    snapshot(router, store, clock, max_age=0 if closed else 30, with_log=True)
    with contextlib.suppress(Refused):
        forget_closed_guest(store)


def main(argv):
    policy = load_policy()
    store = Store()
    router = Router(policy, read_credentials())
    if argv[1:] == ['--collect']:
        if not policy['revoked']:
            collect(policy, router, store, time.time, time.sleep)
        write_status(policy, store, time.time)
        return 0
    if argv[1:] == ['--requests']:
        run_requests(policy, router, store, time.time, time.sleep)
        snapshot(router, store, time.time, max_age=0)
        write_status(policy, store, time.time)
        return 0
    raw = sys.stdin.buffer.readline(8193)
    try:
        need(0 < len(raw) <= 8192 and raw.endswith(b'\n'), 'request_refused')
        result = handle(json.loads(raw), policy, router, store)
    except (Refused, ValueError) as error:
        result = {'state': 'refused', 'reason': str(error) if isinstance(error, Refused) else 'request_refused', 'automatic_retry': False}
    except Exception:
        result = {'state': 'unknown', 'collection_error': 'broker_failure', 'automatic_retry': False}
    sys.stdout.write(json.dumps(result, sort_keys=True, ensure_ascii=False) + '\n')
    sys.stdout.flush()
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
