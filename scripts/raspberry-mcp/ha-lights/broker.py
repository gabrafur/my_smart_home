"""Fixed Home Assistant lighting broker for the Raspberry MCP.

One request per socket connection (systemd Accept=yes). Only the lighting
switches named in the Root-owned policy can be read or switched on/off; no
entity, domain, service, URL or credential comes from the caller. Every command
is recorded before it is sent, rate limited, never retried, and followed by a
readback of the real Home Assistant state. A lost response is reported as
``uncertain`` with whatever state the readback observed.
"""
import datetime
import fcntl
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

POLICY = '/usr/local/lib/raspberry-ha-lights/policy.json'
HA_URL = 'http://127.0.0.1:8123'
MAX_REQUEST = 4096
LEDGER_KEEP_SECONDS = 86400
LEDGER_MAX_ROWS = 512
TOOLS = ('ha_lights_read', 'ha_light_set', 'ha_actions_read', 'ha_action_run', 'ha_entities_read', 'ha_service_call')
ENTITY = re.compile(r'(switch|light)\.[a-z0-9_]{1,64}')
# Household actions beyond lights. The kind fixes the Home Assistant service and the allowed
# verbs; nothing about the service comes from the caller or from the policy file.
ACTION_KINDS = {
    'power': {'domain': 'switch', 'verbs': ('on', 'off'), 'per_hour': 20, 'spacing': 5},
    'poweroff': {'domain': 'script', 'verbs': ('poweroff',), 'per_hour': 3, 'spacing': 30},
    'pulse': {'domain': 'button', 'verbs': ('pulse',), 'per_hour': 6, 'spacing': 20},
}
TARGET = re.compile(r'[a-z0-9_]{1,64}')


# Whole-house control (v4). The owner asked for Eva to reach every household device. The domain and
# service allowlist lives in the Root-owned policy; the denials below are code: the Raspberry's own
# power/restart controls, the garage and pedestrian gate relays, which must not be driven directly, and the Zigbee
# network join window (owner decision 05/12/2026: opening it admits unknown devices to the mesh).
DENIED_ENTITIES = frozenset({'script.raspberry_desligar', 'script.raspberry_reiniciar', 'switch.rele_acionador_portao',
                             'switch.rele_abertura_portao_pedestre', 'button.acionar_portao_de_pedestres',
                             'script.portao_garagem_acionar', 'script.portao_garagem_pulso',
                             'switch.zigbee2mqtt_bridge_permit_join',
                             # The guest Wi-Fi has no password: only the dashboard and Node-RED open it.
                             'script.rede_convidados', 'script.roteador_rede_convidados',
                             # Same infrared topic as the bedroom buttons: one path only for the assistants.
                             'climate.ar_condicionado_quarto_principal'})
DENIED_SUFFIX = ('_restart', '_reboot', '_core_restart')
# Main switch of the house energy meter: cuts the power of the whole house. Listed, never called (owner decision).
MAIN_SWITCH = 'switch.kws_306wf_t1'
DATA_KEYS = frozenset({'brightness', 'brightness_pct', 'color_temp_kelvin', 'rgb_color', 'color_name', 'transition', 'effect',
                       'temperature', 'target_temp_high', 'target_temp_low', 'hvac_mode', 'fan_mode', 'preset_mode',
                       'swing_mode', 'volume_level', 'is_volume_muted', 'source', 'media_content_id', 'media_content_type',
                       'position', 'percentage', 'oscillating', 'command', 'device', 'num_repeats', 'delay_secs',
                       'fan_speed', 'value', 'option', 'humidity'})
STRICT_DOMAINS = {'lock': (10, 10), 'alarm_control_panel': (10, 10)}  # (per hour, spacing seconds)
# Accepted final states read back after a service call; a call without an entry returns `accepted`.
MEDIA_ON = ('on', 'idle', 'playing', 'paused', 'buffering')
GENERIC_EXPECT = {('light', 'turn_on'): ('on',), ('light', 'turn_off'): ('off',), ('switch', 'turn_on'): ('on',),
                  ('switch', 'turn_off'): ('off',), ('fan', 'turn_on'): ('on',), ('fan', 'turn_off'): ('off',),
                  ('lock', 'lock'): ('locked',), ('lock', 'unlock'): ('unlocked', 'open'), ('lock', 'open'): ('open', 'unlocked'),
                  ('media_player', 'turn_on'): MEDIA_ON, ('media_player', 'turn_off'): ('off', 'standby'),
                  ('media_player', 'media_play'): ('playing', 'buffering'), ('media_player', 'media_pause'): ('paused', 'idle'),
                  ('media_player', 'media_stop'): ('idle', 'off', 'standby', 'on'),
                  ('climate', 'turn_off'): ('off',), ('cover', 'open_cover'): ('open', 'opening'),
                  ('cover', 'close_cover'): ('closed', 'closing'), ('input_boolean', 'turn_on'): ('on',),
                  ('input_boolean', 'turn_off'): ('off',), ('vacuum', 'start'): ('cleaning',),
                  ('vacuum', 'pause'): ('paused', 'idle'), ('vacuum', 'stop'): ('idle', 'paused', 'docked'),
                  ('vacuum', 'return_to_base'): ('returning', 'docked'),
                  ('alarm_control_panel', 'alarm_arm_away'): ('armed_away', 'arming'),
                  ('alarm_control_panel', 'alarm_arm_home'): ('armed_home', 'arming'),
                  ('alarm_control_panel', 'alarm_arm_night'): ('armed_night', 'arming'),
                  ('alarm_control_panel', 'alarm_disarm'): ('disarmed',)}
# Slow devices (a TV waking over the network, a vacuum leaving the dock) get a longer read-back window.
READBACK_SECONDS = {'media_player': 20, 'vacuum': 15, 'cover': 15, 'alarm_control_panel': 15, 'climate': 10}


def generic_expect(domain, service, data):
    if (domain, service) == ('climate', 'set_hvac_mode') and type(data.get('hvac_mode')) is str:
        return (data['hvac_mode'],)
    return GENERIC_EXPECT.get((domain, service))
ENTITY_ANY = re.compile(r'[a-z_]{1,32}\.[a-z0-9_]{1,96}')
SERVICE = re.compile(r'[a-z_]{1,48}')


class Refused(Exception):
    pass


def need(ok, reason):
    if not ok:
        raise Refused(reason)


def load_policy(path=POLICY):
    with open(path, 'rb') as handle:
        policy = json.loads(handle.read(65537))
    need(type(policy) is dict and policy.get('schema') == 'ha_lights_policy_v1', 'policy_schema')
    need(type(policy.get('enabled')) is bool and type(policy.get('revoked')) is bool, 'policy_flags')
    targets = policy.get('targets')
    need(type(targets) is dict and 0 < len(targets) <= 32, 'policy_targets')
    for key, row in targets.items():
        need(TARGET.fullmatch(key) and type(row) is dict and set(row) == {'entity_id', 'label'}, 'policy_target_shape')
        need(type(row['entity_id']) is str and ENTITY.fullmatch(row['entity_id']), 'policy_entity')
        need(row['entity_id'] not in DENIED_ENTITIES, 'policy_target_denied')
        need(type(row['label']) is str and 0 < len(row['label']) <= 64, 'policy_label')
    actions = policy.get('actions', {})
    need(type(actions) is dict and len(actions) <= 16, 'policy_actions')
    for key, row in actions.items():
        need(TARGET.fullmatch(key) and type(row) is dict and set(row) == {'entity_id', 'label', 'kind'}, 'policy_action_shape')
        need(row['kind'] in ACTION_KINDS, 'policy_action_kind')
        need(type(row['entity_id']) is str and re.fullmatch(ACTION_KINDS[row['kind']]['domain'] + r'\.[a-z0-9_]{1,64}', row['entity_id']), 'policy_action_entity')
        need(row['entity_id'] not in DENIED_ENTITIES, 'policy_action_denied')
        need(type(row['label']) is str and 0 < len(row['label']) <= 64, 'policy_action_label')
    generic = policy.get('generic')
    if generic is not None:
        need(type(generic) is dict and set(generic) == {'domains', 'per_hour', 'spacing_seconds'}, 'policy_generic')
        need(type(generic['domains']) is dict and 0 < len(generic['domains']) <= 64, 'policy_generic_domains')
        for domain, services in generic['domains'].items():
            need(SERVICE.fullmatch(domain) and type(services) is list and 0 < len(services) <= 64
                 and all(type(x) is str and SERVICE.fullmatch(x) for x in services), 'policy_generic_services')
        need(all(type(generic[k]) is int and 0 < generic[k] <= 3600 for k in ('per_hour', 'spacing_seconds')), 'policy_generic_limits')
    limits = policy.get('limits')
    need(type(limits) is dict and set(limits) == {'commands_per_hour', 'minimum_spacing_seconds', 'readback_seconds'}, 'policy_limits')
    need(all(type(v) is int and 0 < v <= 3600 for v in limits.values()), 'policy_limit_values')
    return policy


def read_token():
    folder = os.environ.get('CREDENTIALS_DIRECTORY')
    need(folder, 'credential_unavailable')
    with open(os.path.join(folder, 'ha-token'), 'rb') as handle:
        value = handle.read(4097).strip().decode('ascii')
    need(0 < len(value) <= 4096 and re.fullmatch(r'[A-Za-z0-9._-]+', value), 'credential_invalid')
    return value


class HomeAssistant:
    def __init__(self, token, base=HA_URL, timeout=8):
        self.token, self.base, self.timeout = token, base, timeout

    def _request(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self.base + path, data=data, method=method, headers={
            'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json'})
        with urllib.request.urlopen(request, timeout=self.timeout) as response:
            return json.loads(response.read(1048577))

    def state(self, entity_id):
        try:
            row = self._request('GET', '/api/states/' + entity_id)
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return {'state': 'missing', 'last_changed': None}
            raise
        result = {key: row.get(key) for key in ('state', 'last_changed', 'last_updated', 'last_reported')}
        if entity_id.startswith('climate.'):
            result['temperature'] = temperature((row.get('attributes') or {}).get('temperature'))
        return result

    def switch(self, entity_id, on):
        domain = entity_id.split('.', 1)[0]
        self._request('POST', '/api/services/%s/%s' % (domain, 'turn_on' if on else 'turn_off'),
                      {'entity_id': entity_id})

    def call(self, domain, service, entity_id, data=None):
        self._request('POST', '/api/services/%s/%s' % (domain, service), dict(data or {}, entity_id=entity_id))

    def all_states(self):
        return self._request('GET', '/api/states')

    def history(self, entity_id, start_iso, end_iso):
        """Recorder rows of one entity with attributes (read-only GET), oldest first."""
        query = urllib.parse.urlencode({'filter_entity_id': entity_id, 'end_time': end_iso, 'significant_changes_only': '0'})
        rows = self._request('GET', '/api/history/period/%s?%s' % (urllib.parse.quote(start_iso), query))
        return rows[0] if type(rows) is list and rows and type(rows[0]) is list else []


class Ledger:
    """Durable command intents/results under one flock; history is never reset."""

    def __init__(self, folder):
        self.path = os.path.join(folder, 'commands.json')
        self.lock = os.path.join(folder, 'ledger.lock')

    def __enter__(self):
        self.fd = os.open(self.lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        fcntl.flock(self.fd, fcntl.LOCK_EX)
        try:
            with open(self.path, 'rb') as handle:
                self.rows = json.loads(handle.read())
        except FileNotFoundError:
            self.rows = []
        need(type(self.rows) is list, 'ledger_invalid')
        return self

    def __exit__(self, *exc):
        os.close(self.fd)

    def save(self, now):
        self.rows = [r for r in self.rows if now - r['at'] < LEDGER_KEEP_SECONDS][-LEDGER_MAX_ROWS:]
        temporary = self.path + '.tmp'
        with open(temporary, 'w') as handle:
            json.dump(self.rows, handle, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, self.path)


UNAVAILABLE = ('unavailable', 'unknown', 'missing', None)
DEVICE_CLASS = re.compile(r'[a-z_]{1,32}')
HISTORY_HOURS = 24
PAGE_DEFAULT, PAGE_MAX = 100, 200


def stamp(value):
    if type(value) is not str:
        return None
    try:
        parsed = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        return None
    return parsed.timestamp() if parsed.tzinfo else None


def iso(ts):
    return datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).isoformat(timespec='seconds')


def freshness(raw, now):
    """Report time vs valid measurement (same contract as ha_states_read): an unknown/unavailable report keeps its
    report time but has no measurement age; the query time is never used as a substitute."""
    state = raw.get('state')
    reported = raw.get('last_reported') or raw.get('last_updated')
    reported = reported if stamp(reported) is not None else None
    changed = raw.get('last_changed') if stamp(raw.get('last_changed')) is not None else None
    available = state not in UNAVAILABLE
    age = None if reported is None else max(0, round(now - stamp(reported)))
    return {'last_changed': changed, 'reported_at': reported, 'report_age_seconds': age,
            'measured_at': reported if available else None, 'age_seconds': age if available else None,
            'age_basis': ('home_assistant_last_report' if reported else 'unknown') if available else 'no_valid_value',
            'available': available}


def describe(policy, key, ha, now=None):
    row = policy['targets'][key]
    try:
        observed = ha.state(row['entity_id'])
        error = None
    except Exception:
        observed, error = {'state': 'unknown', 'last_changed': None}, 'home_assistant_unreachable'
    out = {'target': key, 'label': row['label'], 'entity_id': row['entity_id'], 'state': observed['state'],
           'collection_error': error}
    out.update(freshness(observed, time.time() if now is None else now))
    out['available'] = observed['state'] in ('on', 'off') and not error
    return out


def check_data(data):
    need(type(data) is dict and len(data) <= 8 and set(data) <= DATA_KEYS, 'data_refused')
    for value in data.values():
        scalar = type(value) in (str, int, float, bool) and (type(value) is not str or len(value) <= 512)
        listed = type(value) is list and len(value) <= 4 and all(type(x) in (int, float) for x in value)
        need(scalar or listed, 'data_refused')


def check_generic(name, args, policy):
    generic = policy.get('generic')
    need(generic is not None, 'generic_control_not_installed')
    if name == 'ha_entities_read':
        need(set(args) <= {'host', 'domain', 'search', 'offset', 'page_size'}, 'parameters_refused')
        need(args.get('offset') is None or (type(args['offset']) is int and 0 <= args['offset'] <= 1000), 'parameters_refused')
        need(args.get('page_size') is None or (type(args['page_size']) is int and 1 <= args['page_size'] <= PAGE_MAX),
             'parameters_refused')
        need(args.get('domain') is None or args['domain'] in generic['domains'], 'domain_not_registered')
        need(args.get('search') is None or (type(args['search']) is str and 0 < len(args['search']) <= 64), 'parameters_refused')
        return
    need(set(args) <= {'host', 'domain', 'service', 'entity_id', 'data'} and {'host', 'domain', 'service', 'entity_id'} <= set(args), 'parameters_refused')
    need(args['domain'] in generic['domains'] and args['service'] in generic['domains'][args['domain']], 'service_not_registered')
    need(type(args['entity_id']) is str and ENTITY_ANY.fullmatch(args['entity_id']) and args['entity_id'].split('.')[0] == args['domain'], 'entity_refused')
    need(args['entity_id'] not in DENIED_ENTITIES and not args['entity_id'].endswith(DENIED_SUFFIX), 'entity_denied')
    need(args['entity_id'] != MAIN_SWITCH, 'main_switch_read_only')
    check_data(args.get('data', {}))


def check_args(name, args, policy):
    need(name in TOOLS and type(args) is dict and args.get('host') == 'raspberry', 'parameters_refused')
    if name in ('ha_entities_read', 'ha_service_call'):
        return check_generic(name, args, policy)
    actions = policy.get('actions', {})
    if name == 'ha_actions_read':
        need(set(args) <= {'host', 'target'}, 'parameters_refused')
        need(args.get('target') is None or args['target'] in actions, 'target_not_registered')
        return
    if name == 'ha_action_run':
        need(set(args) == {'host', 'target', 'action'}, 'parameters_refused')
        need(args['target'] in actions, 'target_not_registered')
        need(args['action'] in ACTION_KINDS[actions[args['target']]['kind']]['verbs'], 'action_refused')
        return
    if name == 'ha_lights_read':
        need(set(args) <= {'host', 'target'}, 'parameters_refused')
        need(args.get('target') is None or args['target'] in policy['targets'], 'target_not_registered')
    else:
        need(set(args) == {'host', 'target', 'state'}, 'parameters_refused')
        need(args['target'] in policy['targets'], 'target_not_registered')
        need(args['state'] in ('on', 'off'), 'state_refused')


def action_budget(policy, kind, ledger_rows, now):
    """Whether one more command of this kind fits the hourly limit and spacing right now (no lock, read only)."""
    limit = ACTION_KINDS[kind]
    recent = [r for r in ledger_rows if r.get('scope') == 'action' and r.get('kind') == kind and now - r.get('at', 0) < 3600]
    if len(recent) >= limit['per_hour']:
        return False, 'hourly_command_limit'
    if recent and now - max(r['at'] for r in recent) < limit['spacing']:
        return False, 'minimum_spacing'
    return True, None


def describe_action(policy, key, ha, ledger_rows=(), now=None):
    now = time.time() if now is None else now
    row = policy['actions'][key]
    try:
        observed = ha.state(row['entity_id'])
        error = None
    except Exception:
        observed, error = {'state': 'unknown', 'last_changed': None}, 'home_assistant_unreachable'
    kind = row['kind']
    usable = observed['state'] in ('on', 'off') if kind == 'power' else observed['state'] not in ('unavailable', 'missing')
    if error:
        usable = False
    fits, why = action_budget(policy, kind, ledger_rows, now)
    enabled = policy['enabled'] and not policy['revoked']
    out = {'target': key, 'label': row['label'], 'kind': kind, 'verbs': list(ACTION_KINDS[kind]['verbs']),
           # `state` keeps the v7 meaning (ready for pulse/poweroff); the fields below separate the questions.
           'state': observed['state'] if kind == 'power' else ('ready' if usable else observed['state']),
           'observed_state': observed['state'], 'collection_error': error}
    out.update(freshness(observed, now))
    if kind == 'power':
        out.update(DEVICE_EVIDENCE)
    out.update(available=usable, command_allowed_now=bool(usable and enabled and fits),
               command_blocked_reason=None if usable and enabled and fits else
               ('control_disabled' if not enabled else 'device_unavailable' if not usable else why),
               position_known=kind == 'power',
               effect_readback={'power': 'on_off_state', 'pulse': 'none_pulse_without_position_sensor',
                                'poweroff': 'not_read_back'}[kind])
    return out


def temperature(value):
    return value if type(value) is int or (type(value) is float and math.isfinite(value)) else None


def is_power_switch(policy, entity):
    return any(action['kind'] == 'power' and action['entity_id'] == entity
               for action in policy.get('actions', {}).values())


def setpoint(row):
    return temperature(row.get('temperature')) if row.get('state') not in UNAVAILABLE else None


# These fields describe HA reports. No physical receipt is available through the state API.
DEVICE_EVIDENCE = {'physical_confirmation': 'not_confirmed', 'confirmation_reason': 'no_device_receipt'}

CLIMATE_READINGS = ('current_temperature', 'temperature', 'target_temp_low', 'target_temp_high', 'current_humidity',
                    'hvac_action', 'fan_mode', 'swing_mode', 'preset_mode', 'temperature_unit', 'unit_of_measurement')


def climate_readings(attributes):
    """Numbers and short mode words only: every thermostat reports its measured and set temperatures."""
    out = {'current_temperature': None, 'temperature': None}  # always present: null means not reported
    for key in CLIMATE_READINGS:
        value = attributes.get(key)
        if key in ('temperature', 'current_temperature', 'target_temp_low', 'target_temp_high'):
            if key in attributes:
                out[key] = temperature(value)
            continue
        if type(value) is bool or value is None:
            continue
        if type(value) in (int, float):
            out[key] = value
        elif type(value) is str and len(value) <= 32:
            out[key] = value
    return out


# HA helper (homeassistant/packages/termostatos.yaml) that remembers each thermostat's last non-empty
# set temperature, because several integrations clear `temperature` while the device is off.
LAST_SET_SENSOR = 'sensor.termostatos_ultima_temperatura_ajustada'
STAMP = re.compile(r'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.+-]{8,32}$')


def last_set_readings(rows):
    """entity_id -> (temperature, set_at) from the helper; malformed entries are ignored, never trusted."""
    for row in rows:
        if row.get('entity_id') != LAST_SET_SENSOR:
            continue
        table = (row.get('attributes') or {}).get('temperatures')
        if type(table) is not dict:
            return {}
        out = {}
        for entity, entry in list(table.items())[:64]:
            if type(entity) is not str or not entity.startswith('climate.') or type(entry) is not dict:
                continue
            value, stamp = entry.get('temperature'), entry.get('set_at')
            if temperature(value) is not None:
                out[entity] = (value, stamp if type(stamp) is str and STAMP.fullmatch(stamp) else None)
        return out
    return {}


def climate_history(ha, entity_id, now):
    """Recorder rows of the last HISTORY_HOURS, or None when the recorder could not be read."""
    try:
        return ha.history(entity_id, iso(now - HISTORY_HOURS * 3600), iso(now))
    except Exception:
        return None


LINK_COVERAGE = ['recorder_writes_only_on_change', 'no_integration_poll_time', 'not_device_link_proof']


def temperature_link(rows, available, now, value):
    """Recorder writes include unrelated changes. Cadence cannot establish sample freshness."""
    if not available:
        return {'classification': 'stale_link', 'certainty': 'high', 'basis': 'home_assistant_reports_entity_unavailable',
                'quiet_seconds': None, 'observed_cadence': None, 'coverage': LINK_COVERAGE}
    if value is None:
        return {'classification': 'unknown', 'certainty': 'low', 'basis': 'no_current_temperature',
                'quiet_seconds': None, 'observed_cadence': None, 'coverage': LINK_COVERAGE}
    if rows is None:
        return {'classification': 'unknown', 'certainty': 'low', 'basis': 'history_unavailable', 'quiet_seconds': None,
                'observed_cadence': None, 'coverage': LINK_COVERAGE}
    times = sorted(t for t in (stamp((r.get('last_updated') or r.get('last_changed'))) for r in rows if type(r) is dict)
                   if t is not None and t <= now)
    quiet = max(0, round(now - times[-1])) if times else None
    gaps = [b - a for a, b in zip(times, times[1:])]
    cadence = {'records_in_window': len(times), 'window_hours': HISTORY_HOURS,
               'median_interval_seconds': round(sorted(gaps)[len(gaps) // 2]) if gaps else None,
               'max_interval_seconds': round(max(gaps)) if gaps else None}
    out = {'quiet_seconds': quiet, 'observed_cadence': cadence, 'coverage': LINK_COVERAGE}
    return dict(out, classification='unknown', certainty='low', basis='no_sample_timestamp')


def temperature_since(rows, value, now, key='current_temperature'):
    """Start of the contiguous recorded value, bounded by history coverage."""
    if value is None:
        return None, 'no_value'
    if rows is None:
        return None, 'history_unavailable'
    since = previous = None
    for raw in rows:
        if not isinstance(raw, dict):
            return None, 'invalid_history'
        when = raw.get('last_updated') or raw.get('last_changed')
        ts = stamp(when)
        if ts is None or ts > now or (previous is not None and ts < previous):
            return None, 'invalid_history'
        previous = ts
        current = temperature((raw.get('attributes') or {}).get(key))
        if current != value or raw.get('state') in UNAVAILABLE:
            since = None
        elif since is None:
            since = when
    if since is None:
        return None, 'history_without_this_value'
    first = rows[0] if rows and type(rows[0]) is dict else {}
    if since == (first.get('last_updated') or first.get('last_changed')):
        return since, 'unchanged_for_whole_history_window_%dh' % HISTORY_HOURS
    return since, 'recorder_value_change'


BEDROOM_BUTTON = re.compile(r'button\.ar_condicionado_quarto_principal_(?:1[789]_c|2[0-9]_c|30_c|desligar|alternar_painel)')
IR_NOTE = ('Button state records a press, never the AC state. Temperatures start or adjust cooling. '
           'The panel button toggles the display. No infrared receipt. Never retry automatically.')


def entities_read(args, policy, ha, base):
    generic = policy['generic']
    try:
        rows = ha.all_states()
    except Exception:
        return dict(base, state='unknown', collection_error='home_assistant_unreachable')
    needle = (args.get('search') or '').lower()
    bedroom_buttons = []
    last_set = last_set_readings(rows)
    out = []
    for row in rows:
        entity = row.get('entity_id', '')
        domain = entity.split('.', 1)[0]
        name = (row.get('attributes') or {}).get('friendly_name') or ''
        if domain not in generic['domains'] or entity in DENIED_ENTITIES or entity.endswith(DENIED_SUFFIX):
            continue
        bedroom = BEDROOM_BUTTON.fullmatch(entity)
        alias = bedroom and (needle in 'ar do quarto principal' or needle in 'ar condicionado do quarto principal')
        if needle and not alias and needle not in entity.lower() and needle not in str(name).lower():
            continue
        if bedroom and args.get('domain') == 'climate' and 'press' in generic['domains'][domain]:
            bedroom_buttons.append(entity)
        if args.get('domain') and domain != args['domain']:
            continue
        attributes = row.get('attributes') or {}
        device_class = attributes.get('device_class')
        item = {'entity_id': entity, 'name': str(name)[:64], 'state': str(row.get('state'))[:32],
                'device_class': device_class if type(device_class) is str and DEVICE_CLASS.fullmatch(device_class) else None,
                'services': generic['domains'][domain]}
        item.update(freshness(row, base['observed_at']))
        if bedroom:
            # A never-pressed HA button is unknown but can receive a press.
            item.update(DEVICE_EVIDENCE, note=IR_NOTE, available=item['state'] not in ('unavailable', 'missing'),
                        measured_at=None, age_seconds=None, age_basis='no_device_receipt')
        if is_power_switch(policy, entity):
            item.update(DEVICE_EVIDENCE)
        if domain == 'climate':
            item.update(climate_readings(attributes if item['available'] else {}))
            item.update(DEVICE_EVIDENCE, measured_at=None, age_seconds=None, age_basis='no_sample_timestamp',
                        current_temperature_age_seconds=None, last_set_basis='remembered_ha_target')
            remembered, set_at = last_set.get(entity, (None, None))
            item.update(last_set_temperature=remembered, last_set_at=set_at)  # always present: null means unknown
        out.append(item)
    out.sort(key=lambda r: r['entity_id'])
    offset, size = args.get('offset') or 0, args.get('page_size') or PAGE_DEFAULT
    page = out[offset:offset + size]
    for item in page:
        if item['entity_id'].startswith('climate.'):
            rows = climate_history(ha, item['entity_id'], base['observed_at'])
            now = base['observed_at']
            since, basis = temperature_since(rows, item['current_temperature'], now)
            target_since, target_basis = temperature_since(rows, item['temperature'], now, 'temperature')
            item.update(temperature_value_since=target_since, temperature_value_since_basis=target_basis,
                        current_temperature_value_age_seconds=round(now - stamp(since)) if since else None)
            item['current_temperature_link'] = temperature_link(rows, item['available'], base['observed_at'], item.get('current_temperature'))
            # The attribute has no measurement time of its own: never the entity report or the query time.
            item.update(current_temperature_measured_at=None, current_temperature_age_basis='integration_reports_no_attribute_time',
                        current_temperature_value_since=since, current_temperature_value_since_basis=basis)
    if bedroom_buttons:
        base['related_controls'] = {'domain': 'button', 'service': 'press', 'entity_ids': sorted(bedroom_buttons),
                                    'note': IR_NOTE, **DEVICE_EVIDENCE}
    end = offset + size
    return dict(base, state='observed', entities=page, total=len(out), truncated=end < len(out), offset=offset,
                page_size=size, next_offset=end if end < len(out) else None,
                control_enabled=policy['enabled'] and not policy['revoked'], collection_error=None)


def climate_readback(before, observed, data, sent_at, now):
    """Compare HA snapshots only. A matching cache or mode change never proves application."""
    prior, actual = setpoint(before), setpoint(observed)
    requested = temperature(data.get('temperature'))
    updated, previous = stamp(observed.get('last_updated')), stamp(before.get('last_updated'))
    fresh = (previous is not None and updated is not None and previous <= sent_at < updated <= now)
    comparison = 'unknown'
    if requested is not None and actual is not None:
        if actual != requested:
            comparison = 'reported_different'
        elif fresh and prior is not None and prior != actual:
            comparison = 'changed_to_requested_in_ha'
        else:
            comparison = 'matches_without_change_proof'
    mode = data.get('hvac_mode')
    return dict(DEVICE_EVIDENCE, requested_temperature=requested, before_temperature=prior,
                observed_temperature=actual, temperature_comparison=comparison,
                requested_mode_matches=(observed['state'] == mode if mode and observed['state'] not in UNAVAILABLE else None),
                command_attempted_at=datetime.datetime.fromtimestamp(sent_at, datetime.timezone.utc).isoformat(),
                readback_at=datetime.datetime.fromtimestamp(now, datetime.timezone.utc).isoformat(),
                reported_at=freshness(observed, now)['reported_at'],
                ha_updated_at=observed.get('last_updated') if updated is not None else None)


def service_call(args, policy, ha, ledger, clock, sleep, base):
    generic = policy['generic']
    domain, service, entity, data = args['domain'], args['service'], args['entity_id'], args.get('data', {})
    if not policy['enabled'] or policy['revoked']:
        return dict(base, state='refused', reason='control_disabled', entity_id=entity, command_sent=False, collection_error=None)
    now = clock()
    try:
        before = ha.state(entity)
    except Exception:
        return dict(base, state='refused', reason='home_assistant_unreachable', entity_id=entity, command_sent=False, collection_error=None)
    if before['state'] in ('missing', 'unavailable'):
        return dict(base, state='refused', reason='device_unavailable' if before['state'] == 'unavailable' else 'entity_not_found',
                    entity_id=entity, command_sent=False, collection_error=None)
    bedroom = BEDROOM_BUTTON.fullmatch(entity)
    if bedroom and (service != 'press' or data):
        return dict(base, state='refused', reason='parameters_refused', command_sent=False, collection_error=None)
    power_switch = is_power_switch(policy, entity)
    per_hour, spacing = STRICT_DOMAINS.get(domain, (generic['per_hour'], generic['spacing_seconds']))
    with ledger as book:
        recent = [r for r in book.rows if r.get('scope') == 'generic' and r.get('strict') == (domain in STRICT_DOMAINS)
                  and now - r['at'] < 3600]
        if len(recent) >= per_hour:
            return dict(base, state='refused', reason='hourly_command_limit', entity_id=entity, command_sent=False, collection_error=None)
        if recent and now - max(r['at'] for r in recent) < spacing:
            return dict(base, state='refused', reason='minimum_spacing', entity_id=entity, command_sent=False, collection_error=None)
        entry = {'at': now, 'scope': 'generic', 'strict': domain in STRICT_DOMAINS, 'entity_id': entity,
                 'service': domain + '.' + service, 'before': before['state'], 'outcome': 'intent_recorded'}
        book.rows.append(entry)
        book.save(now)
        sent_at = clock()
        try:
            ha.call(domain, service, entity, data)
            sent = 'accepted'
        except Exception:
            sent = 'uncertain'
        expect = generic_expect(domain, service, data)
        window = max(policy['limits']['readback_seconds'], READBACK_SECONDS.get(domain, 0))
        check_target = domain == 'climate' and service == 'set_temperature'
        deadline = clock() + (window if expect or check_target else 2)
        evidence = DEVICE_EVIDENCE if power_switch or bedroom else {}
        observed = before
        while True:
            try:
                observed = ha.state(entity)
            except Exception:
                observed = {'state': 'unknown', 'last_changed': None}
            done = observed['state'] in expect if expect else clock() >= deadline
            if domain == 'climate':
                evidence = climate_readback(before, observed, data, sent_at, clock())
                if check_target:
                    done = (evidence['temperature_comparison'] == 'changed_to_requested_in_ha'
                            and (not data.get('hvac_mode') or evidence['requested_mode_matches'] is True))
            if done or clock() >= deadline:
                break
            sleep(0.5)
        if domain == 'climate' or power_switch or bedroom:
            outcome = 'uncertain' if sent == 'uncertain' else 'unconfirmed'
        elif expect:
            outcome = 'confirmed' if observed['state'] in expect else ('uncertain' if sent == 'uncertain' else 'unconfirmed')
        else:
            outcome = 'accepted' if sent == 'accepted' else 'uncertain'
        entry['outcome'], entry['observed'], entry['service_call'] = outcome, observed['state'], sent
        book.save(clock())
    return dict(base, **evidence, state=outcome, entity_id=entity, service=domain + '.' + service, before_state=before['state'],
                observed_state=observed['state'], command_sent=True, service_call=sent, collection_error=None,
                note=IR_NOTE if bedroom else None if outcome in ('confirmed', 'accepted') else 'observe with ha_entities_read; the command is never resent automatically')


def run_action(request, policy, ha, ledger, clock, sleep, base):
    args = request['arguments']
    key, verb = args['target'], args['action']
    row = policy['actions'][key]
    kind = ACTION_KINDS[row['kind']]
    entity = row['entity_id']
    if not policy['enabled'] or policy['revoked']:
        return dict(base, state='refused', reason='control_disabled', target=key, command_sent=False, collection_error=None)
    now = clock()
    try:
        before = ha.state(entity)
    except Exception:
        return dict(base, state='refused', reason='home_assistant_unreachable', target=key, command_sent=False,
                    collection_error=None)
    if row['kind'] == 'power' and before['state'] == verb:
        return dict(base, **DEVICE_EVIDENCE, state='unconfirmed', target=key, label=row['label'], requested=verb, observed_state=before['state'],
                    command_sent=False, reason='already_in_requested_state', collection_error=None)
    if before['state'] in ('unavailable', 'missing') or (row['kind'] == 'power' and before['state'] not in ('on', 'off')):
        return dict(base, state='refused', target=key, reason='device_unavailable', observed_state=before['state'],
                    command_sent=False, collection_error=None)
    with ledger as book:
        recent = [r for r in book.rows if r.get('scope') == 'action' and r.get('kind') == row['kind'] and now - r['at'] < 3600]
        if len(recent) >= kind['per_hour']:
            return dict(base, state='refused', target=key, reason='hourly_command_limit', command_sent=False,
                        collection_error=None)
        if recent and now - max(r['at'] for r in recent) < kind['spacing']:
            return dict(base, state='refused', target=key, reason='minimum_spacing', command_sent=False,
                        collection_error=None)
        entry = {'at': now, 'scope': 'action', 'kind': row['kind'], 'target': key, 'entity_id': entity,
                 'requested': verb, 'before': before['state'], 'outcome': 'intent_recorded'}
        book.rows.append(entry)
        book.save(now)
        try:
            if row['kind'] == 'power':
                ha.call('switch', 'turn_on' if verb == 'on' else 'turn_off', entity)
            elif row['kind'] == 'poweroff':
                ha.call('script', 'turn_on', entity)
            else:
                ha.call('button', 'press', entity)
            sent = 'accepted'
        except Exception:
            sent = 'uncertain'
        deadline = clock() + policy['limits']['readback_seconds']
        observed = before
        while True:
            try:
                observed = ha.state(entity)
            except Exception:
                observed = {'state': 'unknown', 'last_changed': None}
            reached = observed['state'] == verb if row['kind'] == 'power' else observed['last_changed'] != before['last_changed']
            if reached or clock() >= deadline:
                break
            sleep(0.5)
        if reached and row['kind'] != 'power':
            outcome = 'confirmed'
        else:
            outcome = 'uncertain' if sent == 'uncertain' else 'unconfirmed'
        entry['outcome'], entry['observed'], entry['service_call'] = outcome, observed['state'], sent
        book.save(clock())
    result = dict(base, state=outcome, target=key, label=row['label'], requested=verb, before_state=before['state'],
                  observed_state=observed['state'], command_sent=True, service_call=sent, collection_error=None,
                  note=None if outcome == 'confirmed' else 'observe with ha_actions_read; the command is never resent automatically')
    if row['kind'] == 'power':
        result.update(DEVICE_EVIDENCE)
    if row['kind'] == 'pulse':
        result['position_unknown'] = 'one pulse runs the next step of the gate cycle (open, stop, close); there is no position sensor'
    if row['kind'] == 'poweroff':
        result['effect_unverified'] = 'Home Assistant ran the shutdown script; the PC state is not read back'
    return result


def handle(request, policy, ha, ledger, clock=time.time, sleep=time.sleep):
    now = clock()
    base = {'source': 'fixed_home_assistant_lighting_broker', 'observed_at': now, 'automatic_retry': False}
    try:
        need(type(request) is dict and set(request) == {'name', 'arguments'}, 'request_refused')
        check_args(request['name'], request['arguments'], policy)
    except Refused as error:
        return dict(base, state='refused', reason=str(error), collection_error=None)
    args = request['arguments']
    if request['name'] == 'ha_entities_read':
        return entities_read(args, policy, ha, base)
    if request['name'] == 'ha_service_call':
        return service_call(args, policy, ha, ledger, clock, sleep, base)
    if request['name'] == 'ha_actions_read':
        keys = [args['target']] if args.get('target') else sorted(policy.get('actions', {}))
        try:
            with ledger as book:
                ledger_rows = list(book.rows)
        except Exception:
            ledger_rows = []
        rows = [describe_action(policy, key, ha, ledger_rows, now) for key in keys]
        return dict(base, state='observed', actions=rows, control_enabled=policy['enabled'] and not policy['revoked'],
                    collection_error=None if all(r['collection_error'] is None for r in rows) else 'partial_observation')
    if request['name'] == 'ha_action_run':
        return run_action(request, policy, ha, ledger, clock, sleep, base)
    if request['name'] == 'ha_lights_read':
        keys = [args['target']] if args.get('target') else sorted(policy['targets'])
        rows = [describe(policy, key, ha, now) for key in keys]
        return dict(base, state='observed', lights=rows, control_enabled=policy['enabled'] and not policy['revoked'],
                    collection_error=None if all(r['collection_error'] is None for r in rows) else 'partial_observation')
    key, wanted = args['target'], args['state']
    entity = policy['targets'][key]['entity_id']
    if not policy['enabled'] or policy['revoked']:
        return dict(base, state='refused', reason='lighting_control_disabled', target=key, collection_error=None)
    before = describe(policy, key, ha)
    if before['collection_error']:
        return dict(base, state='refused', reason='home_assistant_unreachable', target=key, command_sent=False,
                    collection_error=None)
    if before['state'] == wanted:
        return dict(base, state='confirmed', target=key, label=before['label'], requested=wanted,
                    observed_state=before['state'], command_sent=False, reason='already_in_requested_state',
                    collection_error=None)
    if not before['available']:
        return dict(base, state='refused', target=key, reason='device_unavailable', observed_state=before['state'],
                    command_sent=False, collection_error=None)
    limits = policy['limits']
    with ledger as book:
        recent = [r for r in book.rows if r.get('scope') != 'action' and now - r['at'] < 3600]
        if len(recent) >= limits['commands_per_hour']:
            return dict(base, state='refused', target=key, reason='hourly_command_limit', command_sent=False,
                        collection_error=None)
        if recent and now - max(r['at'] for r in recent) < limits['minimum_spacing_seconds']:
            return dict(base, state='refused', target=key, reason='minimum_spacing', command_sent=False,
                        collection_error=None)
        row = {'at': now, 'target': key, 'entity_id': entity, 'requested': wanted, 'before': before['state'],
               'outcome': 'intent_recorded'}
        book.rows.append(row)
        book.save(now)
        try:
            ha.switch(entity, wanted == 'on')
            sent = 'accepted'
        except Exception:
            sent = 'uncertain'
        deadline = clock() + limits['readback_seconds']
        observed = before['state']
        while True:
            try:
                observed = ha.state(entity)['state']
            except Exception:
                observed = 'unknown'
            if observed == wanted or clock() >= deadline:
                break
            sleep(0.5)
        outcome = 'confirmed' if observed == wanted else ('uncertain' if sent == 'uncertain' else 'unconfirmed')
        row['outcome'], row['observed'], row['service_call'] = outcome, observed, sent
        book.save(clock())
    return dict(base, state=outcome, target=key, label=before['label'], requested=wanted, before_state=before['state'],
                observed_state=observed, command_sent=True, service_call=sent, collection_error=None,
                note=None if outcome == 'confirmed' else 'observe with ha_lights_read; the command is never resent automatically')


def main():
    raw = sys.stdin.buffer.readline(MAX_REQUEST + 1)
    try:
        need(0 < len(raw) <= MAX_REQUEST and raw.endswith(b'\n'), 'request_refused')
        request = json.loads(raw)
        policy = load_policy()
        result = handle(request, policy, HomeAssistant(read_token()),
                        Ledger(os.environ.get('STATE_DIRECTORY', '/var/lib/raspberry-ha-lights')))
    except Refused as error:
        result = {'state': 'refused', 'reason': str(error), 'collection_error': None, 'automatic_retry': False}
    except Exception:
        result = {'state': 'unknown', 'collection_error': 'broker_failure', 'automatic_retry': False}
    sys.stdout.write(json.dumps(result, sort_keys=True) + '\n')
    sys.stdout.flush()


if __name__ == '__main__':
    main()
