"""Read-only Home Assistant state broker for the Raspberry MCP (v2).

One request per socket connection (systemd Accept=yes). Only the entities named in
the Root-owned policy can be read. Since v2 the policy is regenerated every night by
the Eva exposure stage (see docs/EXPOSICAO_ENTIDADES_EVA.md), so it can hold hundreds
of entities; the caller narrows a listing with `domain` and `search`.

No entity outside the policy, no service, URL, attribute or credential comes from the
caller. The broker reads states with GET. The single POST it can make is the fixed,
read-only `todo/get_items` (with return_response) for a todo list the policy marks
with `content: todo_items`; calendar events use GET /api/calendars. Free text only
leaves as the summary of a calendar event or todo item of a policy-allowed list,
trimmed and without location or description. Everything else keeps the v1 rule:
only listed attributes, only short machine values.

v4: Zigbee lights and switches by exact id. `light.*`/`switch.*` stay out of the policy
and out of every listing; one can only be read by `entity_id`/`entity_ids` when the Home
Assistant entity registry binds it to a Zigbee2MQTT device (unique_id `0x<ieee>_..._zigbee2mqtt`).
Their measurement time is the device radio contact persisted by Zigbee2MQTT (`lastSeen`),
never the Home Assistant report time: a republished cache or a Home Assistant restart moves
`last_reported` without the device saying anything.
"""
import datetime
import hashlib
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

POLICY = '/usr/local/lib/raspberry-ha-states/policy.json'
HA_URL = 'http://127.0.0.1:8123'
MAX_REQUEST = 4096
MAX_POLICY_BYTES = 1048576
MAX_ENTITIES = 1000
MAX_ROWS = 150          # default page size
MAX_PAGE = 300          # one page can cover the whole exposed set (one capture)
MAX_IDS = 50
# Binary sensor device classes: what `on` means (Home Assistant semantics). `off` is the opposite.
ON_MEANING = {'battery': 'low', 'battery_charging': 'charging', 'carbon_monoxide': 'detected', 'cold': 'cold',
              'connectivity': 'connected', 'door': 'open', 'garage_door': 'open', 'gas': 'detected', 'heat': 'hot',
              'light': 'light_detected', 'lock': 'unlocked', 'moisture': 'wet', 'motion': 'detected', 'moving': 'moving',
              'occupancy': 'detected', 'opening': 'open', 'plug': 'plugged_in', 'power': 'power_detected',
              'presence': 'home', 'problem': 'problem', 'running': 'running', 'safety': 'unsafe', 'smoke': 'detected',
              'sound': 'detected', 'tamper': 'tampering', 'update': 'update_available', 'vibration': 'detected',
              'window': 'open'}
OFF_MEANING = {'battery': 'normal', 'battery_charging': 'not_charging', 'carbon_monoxide': 'clear', 'cold': 'normal',
               'connectivity': 'disconnected', 'door': 'closed', 'garage_door': 'closed', 'gas': 'clear', 'heat': 'normal',
               'light': 'no_light', 'lock': 'locked', 'moisture': 'dry', 'motion': 'clear', 'moving': 'stopped',
               'occupancy': 'clear', 'opening': 'closed', 'plug': 'unplugged', 'power': 'no_power', 'presence': 'away',
               'problem': 'ok', 'running': 'not_running', 'safety': 'safe', 'smoke': 'clear', 'sound': 'clear',
               'tamper': 'clear', 'update': 'up_to_date', 'vibration': 'clear', 'window': 'closed'}
DEVICE_CLASS = re.compile(r'[a-z_]{1,32}')
TOOL = 'ha_states_read'
HISTORY_TOOL = 'ha_history_read'
HISTORY_DOMAINS = ('sensor', 'binary_sensor', 'input_boolean', 'input_number')
# House energy meter commands and limits: their past is readable here; ha-lights refuses the main switch.
METER_HISTORY = frozenset({'switch.kws_306wf_t1', 'time.kws_306wf_t1_timer', 'button.kws_306wf_t1_clear_energy',
                           'button.kws_306wf_t1_clear_runtime'} | {'number.kws_306wf_t1_' + name for name in (
                               'over_voltage_threshold', 'under_voltage_threshold', 'over_current_threshold', 'over_power',
                               'over_temperature_threshold', 'energy_limit', 'voltage_balance', 'current_balance',
                               'reset_delay', 'display_timeout')})
METER_STATUS = {'sensor.house_energy_meter_status': ('ok', 'late', 'frozen', 'offline')}
MAX_HISTORY_RECORDS = 30000
HISTORY_PAGE = 50
# Readable domains. Presence (person, device_tracker, zone), actuators and free-text
# inputs are absent on purpose; this regex is the code-side floor under any policy.
READ_DOMAINS = ('sensor', 'binary_sensor', 'input_boolean', 'update', 'weather', 'sun', 'input_number',
                'input_select', 'input_datetime', 'calendar', 'todo', 'event')
ENTITY = re.compile(r'(%s)\.[a-z0-9_]{1,80}' % '|'.join(READ_DOMAINS))
ATTRIBUTE = re.compile(r'[a-z_]{1,40}')
SEARCH = re.compile(r'[A-Za-z0-9_ À-ÿ]{1,40}')
CONTENT = {'calendar': 'calendar_events', 'todo': 'todo_items'}
# Short machine values only (versions, reasons, ISO timestamps, units, short words); anything else is withheld.
SAFE_TEXT = re.compile(r'[\w ._:+%/°µ,()-]{0,64}')
PRESSURE_RULE_ENTITY = re.compile(r'binary_sensor\.raspberry_pi_(?:cpu|memory|swap)_(?:warning|critical)')
PRESSURE_THRESHOLD = re.compile(r'>= [0-9]{1,3} % for [0-9]{1,3} min')
MEMORY_PRESSURE_ENTITY = 'sensor.raspberry_pi_memory_pressure'
ROUTER_INTERNET_ENTITY = 'sensor.roteador_internet'
THROTTLING_ENTITY = 'sensor.raspberry_pi_throttled_hex'
THROTTLING_ALERT_ENTITIES = ('binary_sensor.raspberry_pi_hardware_warning', 'binary_sensor.raspberry_pi_hardware_critical')
THROTTLING_ENTITIES = (THROTTLING_ENTITY, *THROTTLING_ALERT_ENTITIES)
THROTTLING_MASK = re.compile(r'0x[0-9a-f]{1,8}', re.IGNORECASE)
# Matches the host collector's validity window in raspberry_pi_health.py.
THROTTLING_MAX_AGE = 300
PRODUCER_CLOCKS = {MEMORY_PRESSURE_ENTITY: 'collected_at', 'sensor.raspberry_projects_mcp_state': 'collected_at',
                   'sensor.raspberry_vault_state': 'last_checked_at', ROUTER_INTERNET_ENTITY: 'observed_at'}
# 12/12/2026: SSD health is read every 5 minutes; its age is the time the disk answered (measured_at),
# never Home Assistant's last report, which moves every minute with the raw sensor.
SSD_SMART_ENTITIES = ('sensor.raspberry_pi_system_disk_smart', 'sensor.raspberry_pi_system_disk_temperature',
                      'binary_sensor.raspberry_pi_system_disk_smart_critical', 'sensor.raspberry_pi_system_disk_media_errors',
                      'sensor.raspberry_pi_system_disk_wear', 'sensor.raspberry_pi_system_disk_spare',
                      'sensor.raspberry_pi_system_disk_data_written', 'sensor.raspberry_pi_system_disk_power_on_hours',
                      'sensor.raspberry_pi_system_disk_unsafe_shutdowns')
PRODUCER_CLOCKS.update(dict.fromkeys(SSD_SMART_ENTITIES, 'measured_at'))
MEMORY_PRESSURE_RULE = 'low_ram_sustained_psi_v1'
MEMORY_PRESSURE_THRESHOLDS = {
    'binary_sensor.raspberry_pi_swap_warning': 'RAM < 1536 MiB and < 20% with PSI some over 10 min',
    'binary_sensor.raspberry_pi_swap_critical': 'RAM < 1536 MiB and < 20% with PSI full over 10 min',
}
CONTROL = re.compile(r'[\x00-\x1f\x7f]+')
UNAVAILABLE = ('unavailable', 'unknown', 'missing')
# v4 Zigbee actuators, read by exact id only (never listed). Read-only bind mounts of the unit.
ACTUATOR = re.compile(r'(light|switch)\.[a-z0-9_]{1,80}')
REGISTRY = '/run/ha-states-sources/core.entity_registry'
ZIGBEE_DATABASE = '/run/ha-states-sources/zigbee2mqtt-database.db'
ZIGBEE_UNIQUE = re.compile(r'(0x[0-9a-f]{16})_(?:light|switch)(?:_[a-z0-9]{1,16})?_zigbee2mqtt')
# The gate relay stays out (gates, locks and alarm are not readable here); only Node-RED drives it.
ACTUATOR_DENIED = frozenset({'switch.rele_acionador_portao'})
# Zigbee2MQTT pings a silent router after 10 minutes (active availability timeout); 25 minutes of
# silence means the radio contact is no longer recent enough to vouch for the state.
DEVICE_CONTACT_MAX_AGE = 1500
# lastSeen is stamped when the frame arrives, just before Home Assistant records the change.
STATE_CHANGE_SKEW = 5
# v5 coverage view: what Home Assistant has versus what the assistant can read, and why not.
DEVICE_REGISTRY = '/run/ha-states-sources/core.device_registry'
AREA_REGISTRY = '/run/ha-states-sources/core.area_registry'
EXPOSURE_LIB = '/usr/local/lib/raspberry-eva-exposure'
LIGHTS_LIB = '/usr/local/lib/raspberry-ha-lights'
# Exclusion reasons whose entity ids could reveal people, places or identifiers: counted, never listed.
WITHHELD_REASONS = frozenset({'presence', 'personal_content', 'trip_content', 'physical_identifier',
                              'network_identifier', 'duplicate_alias', 'invalid_entity_id', 'private_name'})
# Work computers: each field only leaves with a value foreseen here, so no name or free text can pass.
WORK_COMPUTER = re.compile(r'sensor\.work_computer_[123]')
# Any other id of that family could carry the name of a company. Refused here, whatever the installed rules say.
PRIVATE_NAME = re.compile(r'[a-z_]+\.work_computer(?!_[123]$)|(?!sensor\.)[a-z_]+\.work_computer')
WORK_COMPUTER_STATES = UNAVAILABLE + ('on', 'off', 'hibernating', 'not_answering', 'not_registered')
WORK_COMPUTER_TIME = re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z')
WORK_COMPUTER_VALUES = {
    **dict.fromkeys(('can_wake', 'plugged'), lambda v: type(v) is bool),
    **dict.fromkeys(('last_seen_at', 'last_command_at'), lambda v: type(v) is str and bool(WORK_COMPUTER_TIME.fullmatch(v)) and stamp(v) is not None),
    'battery': lambda v: type(v) in (int, float) and 0 <= v <= 100,
    'screen': lambda v: v in ('on', 'off'),
    'last_command': lambda v: v in ('wake', 'screen_on', 'screen_off', 'hibernate', 'poweroff'),
    'result': lambda v: v in ('sent', 'not_sent', 'confirmed', 'not_confirmed', 'refused'),
}
NO_RECENT_REPORT = 86400
CLOUD = frozenset({'icloud', 'kia_uvo', 'google', 'alexa_media', 'tuya', 'lg_thinq', 'onedrive', 'met', 'marketplace',
                   'anthropic', 'claude_code_chat', 'remote_calendar', 'moni_mobile', 'google_translate', 'mobile_app'})
LAN = frozenset({'samsungtv', 'ipp', 'hp_printer', 'tuya_local', 'smlight', 'command_line'})
COVERAGE_STATUS = {
    'observed': 'readable and reporting a valid value',
    'no_recent_report': 'readable, valid value, but Home Assistant received nothing for 24 h (not a device-contact test)',
    'unavailable': 'readable, Home Assistant marks the entity unavailable',
    'unknown': 'readable, value unknown or entity missing from the live state machine',
    'out_of_scope': 'not readable by the assistant; reason names the rule',
}
CALENDAR_DAYS = 14
MAX_EVENTS = 30
MAX_ITEMS = 100


class Refused(Exception):
    pass


def need(ok, reason):
    if not ok:
        raise Refused(reason)


def load_policy(path=POLICY):
    with open(path, 'rb') as handle:
        raw = handle.read(MAX_POLICY_BYTES + 1)
    need(len(raw) <= MAX_POLICY_BYTES, 'policy_size')
    policy = json.loads(raw)
    need(type(policy) is dict and policy.get('schema') in ('ha_states_policy_v1', 'ha_states_policy_v2'), 'policy_schema')
    keys = {'schema', 'enabled', 'revoked', 'entities'}
    if policy['schema'] == 'ha_states_policy_v2':
        keys = keys | {'generated'}
        need(type(policy.get('generated')) is dict and len(policy['generated']) <= 16
             and all(type(v) in (str, int, bool) or v is None for v in policy['generated'].values()), 'policy_generated')
    need(set(policy) == keys, 'policy_shape')
    need(type(policy['enabled']) is bool and type(policy['revoked']) is bool, 'policy_flags')
    entities = policy['entities']
    need(type(entities) is dict and 0 < len(entities) <= MAX_ENTITIES, 'policy_entities')
    for entity_id, row in entities.items():
        need(ENTITY.fullmatch(entity_id), 'policy_entity')
        need(type(row) is dict and set(row) in ({'label', 'attributes'}, {'label', 'attributes', 'content'}), 'policy_entity_shape')
        need(type(row['label']) is str and 0 < len(row['label']) <= 64, 'policy_label')
        need(type(row['attributes']) is list and len(row['attributes']) <= 12
             and all(type(a) is str and ATTRIBUTE.fullmatch(a) for a in row['attributes']), 'policy_attributes')
        need('content' not in row or row['content'] == CONTENT.get(entity_id.split('.')[0]), 'policy_content')
    return policy


def read_token():
    folder = os.environ.get('CREDENTIALS_DIRECTORY')
    need(folder, 'credential_unavailable')
    with open(os.path.join(folder, 'ha-token'), 'rb') as handle:
        value = handle.read(4097).strip().decode('ascii')
    need(0 < len(value) <= 4096 and re.fullmatch(r'[A-Za-z0-9._-]+', value), 'credential_invalid')
    return value


class HomeAssistant:
    """GET states and calendar events; the one POST is the fixed read-only todo/get_items."""

    TODO_ITEMS = '/api/services/todo/get_items?return_response'

    def __init__(self, token, base=HA_URL, timeout=6):
        self.token, self.base, self.timeout = token, base, timeout

    def _fetch(self, path, body=None, limit=262145):
        headers = {'Authorization': 'Bearer ' + self.token}
        if body is not None:
            headers['Content-Type'] = 'application/json'
        request = urllib.request.Request(self.base + path, method='GET' if body is None else 'POST', headers=headers,
                                         data=None if body is None else json.dumps(body).encode())
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                return json.loads(response.read(limit))
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            raise

    def state(self, entity_id):
        return self._fetch('/api/states/' + entity_id)

    def states(self):
        return self._fetch('/api/states', limit=16777217)

    def history(self, entity_id, start, end):
        query = urllib.parse.urlencode({'filter_entity_id': entity_id, 'end_time': end,
                                       'minimal_response': '1', 'no_attributes': '1'})
        return self._fetch('/api/history/period/%s?%s' % (urllib.parse.quote(start, safe=''), query),
                           limit=2097153)

    def calendar_events(self, entity_id, start, end):
        query = urllib.parse.urlencode({'start': start, 'end': end})
        return self._fetch('/api/calendars/%s?%s' % (entity_id, query))

    def todo_items(self, entity_id):
        need(entity_id.startswith('todo.'), 'content_refused')
        return self._fetch(self.TODO_ITEMS, {'entity_id': entity_id, 'status': ['needs_action']})


def scalar(value):
    if value is None or type(value) is bool:
        return value
    if type(value) in (int, float):
        return value if value == value and abs(value) < 1e15 else None
    if type(value) is str and SAFE_TEXT.fullmatch(value):
        return value
    if type(value) is list and len(value) <= 30 and all(type(v) is not list for v in value):
        return [scalar(v) for v in value]
    return '[withheld]'


def text(value, limit=120):
    """Summary text of an allowed calendar or todo list: no control characters, trimmed."""
    if type(value) is not str:
        return None
    return ' '.join(CONTROL.sub(' ', value).split())[:limit] or None


def when(value):
    if type(value) is dict:
        value = value.get('dateTime') or value.get('date')
    return value if type(value) is str and SAFE_TEXT.fullmatch(value) else None


def public_policy(policy):
    """The policy without private ids, and with the fixed label of each work computer."""
    return dict(policy, entities={
        entity_id: dict(rule, label='Computador de trabalho ' + entity_id[-1],
                        attributes=[name for name in rule['attributes'] if name in WORK_COMPUTER_VALUES])
        if WORK_COMPUTER.fullmatch(entity_id) else rule
        for entity_id, rule in policy['entities'].items() if not PRIVATE_NAME.match(entity_id)})


def work_computer_raw(entity_id, raw):
    """The raw state of a work computer with every unforeseen value removed; any other entity passes unchanged."""
    if type(raw) is not dict or not WORK_COMPUTER.fullmatch(entity_id):
        return raw
    attributes = raw.get('attributes') if type(raw.get('attributes')) is dict else {}
    state = raw.get('state')
    # Times leave rewritten from their value, never as the text that arrived.
    times = {key: None if stamp(raw.get(key)) is None else utc(stamp(raw[key])) for key in ('last_changed', 'last_updated', 'last_reported')}
    return dict(raw, **times, state=state if type(state) is str and state in WORK_COMPUTER_STATES else 'unknown',
                attributes={name: utc(stamp(value)) if name in ('last_seen_at', 'last_command_at') else value for name, value in attributes.items()
                            if type(value) in (str, bool, int, float) and WORK_COMPUTER_VALUES.get(name, lambda v: False)(value)})


def stamp(value):
    if type(value) is not str:
        return None
    try:
        parsed = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        return None
    return parsed.timestamp() if parsed.tzinfo else None


class ZigbeeSources:
    """Registry binding entity -> Zigbee device and the persisted radio contact of each device."""

    def __init__(self, registry=REGISTRY, database=ZIGBEE_DATABASE):
        self.registry, self.database = registry, database
        self._bindings = self._contacts = None

    def bindings(self):
        if self._bindings is None:
            with open(self.registry, 'rb') as handle:
                raw = handle.read(16 * 1048576 + 1)
            need(len(raw) <= 16 * 1048576, 'registry_size')
            entities = json.loads(raw)['data']['entities']
            found = {}
            for entry in entities:
                if type(entry) is not dict or entry.get('platform') != 'mqtt' or entry.get('disabled_by') is not None:
                    continue
                entity_id, unique = entry.get('entity_id'), entry.get('unique_id')
                match = ZIGBEE_UNIQUE.fullmatch(unique) if type(unique) is str else None
                if type(entity_id) is str and ACTUATOR.fullmatch(entity_id) and match:
                    found[entity_id] = match[1]
            self._bindings = found
        return self._bindings

    def contacts(self):
        if self._contacts is None:
            with open(self.database, 'rb') as handle:
                raw = handle.read(4 * 1048576 + 1)
            need(len(raw) <= 4 * 1048576, 'zigbee_database_size')
            found = {}
            for line in raw.decode('utf-8').splitlines():
                if not line.strip():
                    continue
                row = json.loads(line)
                if type(row) is dict and type(row.get('ieeeAddr')) is str:
                    seen = row.get('lastSeen')
                    found[row['ieeeAddr']] = {
                        'last_seen': seen / 1000 if type(seen) in (int, float) and 0 < seen < 1e14 else None,
                        'type': row.get('type') if row.get('type') in ('Router', 'EndDevice') else None}
            self._contacts = found
        return self._contacts


def _load_module(name, path):
    import importlib.util
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _registry(path, key):
    with open(path, 'rb') as handle:
        raw = handle.read(16 * 1048576 + 1)
    need(len(raw) <= 16 * 1048576, 'registry_size')
    return json.loads(raw)['data'][key]


def integration_of(entry):
    platform = entry.get('platform') if type(entry) is dict and type(entry.get('platform')) is str else None
    if platform == 'mqtt' and type(entry.get('unique_id')) is str and entry['unique_id'].endswith('_zigbee2mqtt'):
        return 'zigbee2mqtt'
    return platform if platform and re.fullmatch(r'[a-z0-9_]{1,40}', platform) else 'not_in_registry'


def dependencies_of(integration):
    if integration == 'zigbee2mqtt':
        return ['homeassistant', 'mosquitto', 'zigbee2mqtt', 'zigbee_coordinator']
    if integration == 'mqtt':
        return ['homeassistant', 'mosquitto']
    if integration in CLOUD:
        return ['homeassistant', 'internet', 'vendor_cloud']
    if integration in LAN:
        return ['homeassistant', 'local_network']
    return ['homeassistant']


class CoverageSources:
    """Root-owned inputs of the coverage view: registries (bind mounts) and the installed exposure/control rules."""

    def __init__(self, registry=REGISTRY, devices=DEVICE_REGISTRY, areas=AREA_REGISTRY,
                 exposure=EXPOSURE_LIB, lights=LIGHTS_LIB):
        self.paths = registry, devices, areas, exposure, lights

    def load(self):
        registry, devices, areas, exposure, lights = self.paths
        entries = {e['entity_id']: e for e in _registry(registry, 'entities')
                   if type(e) is dict and type(e.get('entity_id')) is str}
        device_area = {d.get('id'): d.get('area_id') for d in _registry(devices, 'devices') if type(d) is dict}
        area_ids = {a.get('id') for a in _registry(areas, 'areas') if type(a) is dict}
        reconcile = _load_module('coverage_reconcile', exposure + '/reconcile.py')
        with open(exposure + '/rules.json') as h:
            rules = json.load(h)
        with open(exposure + '/pinned.json') as h:
            pinned = json.load(h)['entities']
        control = _load_module('coverage_lights', lights + '/broker.py')
        with open(lights + '/policy.json') as h:
            lights_policy = json.load(h)
        return {'entries': entries, 'device_area': device_area, 'area_ids': area_ids, 'rules': rules, 'pinned': pinned,
                'classify': reconcile.classify, 'generic': set((lights_policy.get('generic') or {}).get('domains') or {}),
                'denied': set(control.DENIED_ENTITIES), 'denied_suffix': tuple(control.DENIED_SUFFIX)}


def coverage_view(args, policy, ha, now, zigbee, sources):
    base = {'source': 'fixed_home_assistant_state_broker', 'view': 'coverage', 'observed_at': now, 'automatic_retry': False,
            'coverage': ['home_assistant_live_states', 'entity_device_area_registries', 'installed_exposure_rules',
                         'installed_control_policy', 'withheld_ids_counted_only', 'no_device_contact_test'],
            'status_definitions': COVERAGE_STATUS}
    try:
        listing = ha.states()
        need(type(listing) is list, 'home_assistant_response_invalid')
    except Exception:
        return dict(base, state='unknown', collection_error='home_assistant_unreachable')
    try:
        src = sources.load()
    except Exception:
        return dict(base, state='unknown', collection_error='coverage_sources_unavailable')
    try:
        bindings = zigbee.bindings()
    except Exception:
        bindings = {}
    live = {s['entity_id']: s for s in listing if type(s) is dict and type(s.get('entity_id')) is str}
    _, excluded = src['classify'](list(live.values()), src['rules'], src['pinned'], ENTITY, now)
    disabled = {e for e, entry in src['entries'].items() if entry.get('disabled_by') is not None and e not in live}
    # Registry entries without a live state obey the same private-id rules.
    _, offline = src['classify'](list(live.values()) + [{'entity_id': e} for e in src['entries'] if e not in live],
                                 src['rules'], src['pinned'], ENTITY, now)
    ids = sorted(set(live) | {e for e, entry in src['entries'].items() if entry.get('disabled_by') is None} | disabled)
    deny = [(re.compile(d['pattern']), d['reason']) for d in src['rules'].get('deny_patterns', [])]

    def private_name(entity_id):
        return bool(PRIVATE_NAME.match(entity_id)) or entity_id not in src['pinned'] and any(
            why == 'private_name' and pattern.search(entity_id.split('.', 1)[1]) for pattern, why in deny)

    def private_offline(entity_id, integration):
        if entity_id in src['pinned']:
            return None
        why = offline.get(entity_id)
        return why if why in WITHHELD_REASONS else 'presence' if private_offline_rule(entity_id, integration) else None

    def private_offline_rule(entity_id, integration):
        domain, object_id = entity_id.split('.', 1)
        return (src['rules'].get('excluded_domains', {}).get(domain) in WITHHELD_REASONS or integration in ('mobile_app', 'icloud')
                or any(why in WITHHELD_REASONS and pattern.search(object_id) for pattern, why in deny))
    rows, withheld = [], 0
    by_domain, by_integration, totals = {}, {}, {'total': 0, 'read_path': {}, 'status': {}, 'out_of_scope': {}}

    def count(slot, row):
        slot['total'] = slot.get('total', 0) + 1
        for field in ('read_path', 'status'):
            slot[field][row[field]] = slot[field].get(row[field], 0) + 1
        if row['reason']:
            slot['out_of_scope'][row['reason']] = slot['out_of_scope'].get(row['reason'], 0) + 1

    def bump(table, key, row):
        count(table.setdefault(key, {'total': 0, 'read_path': {}, 'status': {}, 'out_of_scope': {}}), row)

    for entity_id in ids:
        domain = entity_id.split('.', 1)[0]
        entry = src['entries'].get(entity_id, {})
        raw = work_computer_raw(entity_id, live.get(entity_id))
        integration = integration_of(entry) if entry else 'not_in_registry'
        area = entry.get('area_id') or src['device_area'].get(entry.get('device_id'))
        reason = None
        # An id known only from the registry must pass the private rules before any read path names it.
        private = private_offline(entity_id, integration) if raw is None else None
        if entity_id in disabled:
            path = 'none'
            reason = private or 'disabled_in_home_assistant'
        elif entity_id in policy['entities']:
            path = 'ha_states_read'
        elif private:
            path, reason = 'none', private
        elif entity_id in bindings and entity_id not in ACTUATOR_DENIED:
            path = 'ha_states_read_by_exact_id'
        elif domain in src['generic'] and entity_id not in src['denied'] and not entity_id.endswith(src['denied_suffix']):
            path = 'ha_entities_read'
        elif domain == 'camera':
            path = 'coverage_state_only'
        else:
            path = 'none'
            denied = entity_id in src['denied'] or entity_id.endswith(src['denied_suffix']) or entity_id in ACTUATOR_DENIED
            reason = 'control_denied_entity' if denied and domain in src['generic'] else (
                excluded.get(entity_id) or ('not_in_live_states' if raw is None else 'pending_nightly_review'))
        state = raw.get('state') if type(raw) is dict else None
        reported = (raw.get('last_reported') or raw.get('last_updated')) if type(raw) is dict else None
        reported_ts = stamp(reported)
        if path == 'ha_states_read' and entity_id in THROTTLING_ENTITIES:
            state = row_from(entity_id, policy['entities'][entity_id], raw, now)['state']
        if reason:
            status = 'out_of_scope'
        elif raw is None or state in ('unknown', None):
            status = 'unknown'
        elif state == 'unavailable':
            status = 'unavailable'
        elif reported_ts is not None and now - reported_ts > NO_RECENT_REPORT:
            status = 'no_recent_report'
        else:
            status = 'observed'
        # A private name stays hidden whatever the domain or the read path of the entity.
        hidden = reason in WITHHELD_REASONS or private_name(entity_id)
        attributes = raw.get('attributes') if type(raw) is dict and type(raw.get('attributes')) is dict else {}
        device_class = attributes.get('device_class')
        row = {'entity_id': None if hidden else entity_id, 'domain': domain, 'integration': integration,
               'area': None if hidden or area not in src['area_ids'] else area,
               'function': device_class if not hidden and type(device_class) is str and DEVICE_CLASS.fullmatch(device_class) else domain,
               'dependencies': dependencies_of(integration), 'read_path': path, 'status': status, 'reason': reason,
               'state': scalar(state) if path != 'none' and not hidden and type(state) is str and len(state) <= 32 else None,
               'reported_at': None if hidden or reported_ts is None else reported,
               'report_age_seconds': None if hidden or reported_ts is None else max(0, round(now - reported_ts))}
        withheld += hidden
        count(totals, row)
        bump(by_domain, domain, row)
        bump(by_integration, integration, row)
        rows.append(row)
    domain_filter, search = args.get('domain'), (args.get('search') or '').casefold().strip()
    status_filter = args.get('status')
    shown = [r for r in rows if r['entity_id'] and (not domain_filter or r['domain'] == domain_filter)
             and (not status_filter or r['status'] == status_filter)
             and all(w in (r['entity_id'] + ' ' + r['integration'] + ' ' + (r['area'] or '')).casefold() for w in search.split())]
    offset, size = args.get('offset') or 0, args.get('page_size') or MAX_ROWS
    capture = hashlib.sha256(json.dumps([[r['entity_id'], r['read_path'], r['reason']] for r in rows]).encode()).hexdigest()[:16]
    end = offset + size
    return dict(base, state='observed', collection_error=None, totals=totals, by_domain=by_domain,
                by_integration=by_integration, withheld_ids=withheld, items=shown[offset:end], total_items=len(shown),
                offset=offset, page_size=size, next_offset=end if end < len(shown) else None, capture_id=capture)


def actuator_registered(entity_id, zigbee):
    """None when registered; otherwise the static refusal reason."""
    if entity_id in ACTUATOR_DENIED:
        return 'zigbee_actuator_denied'
    if PRIVATE_NAME.match(entity_id):
        return 'entity_not_registered'
    try:
        bound = entity_id in zigbee.bindings()
    except Exception:
        return 'zigbee_registry_unavailable'
    return None if bound else 'entity_not_registered'


def actuator_row(entity_id, raw, zigbee, now):
    """Live Home Assistant state of one Zigbee light/switch, timed by the device radio contact."""
    row = {'entity_id': entity_id, 'label': None, 'state': None, 'unit': None, 'device_class': None, 'meaning': None,
           'attributes': {}, 'last_changed': None, 'last_updated': None, 'last_reported': None,
           'reported_at': None, 'report_age_seconds': None, 'measured_at': None, 'age_seconds': None,
           'age_basis': 'no_recent_device_confirmation', 'available': False, 'collection_error': None,
           'origin': 'zigbee2mqtt_device_last_seen', 'zigbee_device_type': None, 'device_last_seen_at': None,
           'device_last_seen_age_seconds': None, 'confirmation': 'not_confirmed', 'confirmation_reason': None,
           'confirmation_scope': 'device_radio_contact_at_or_after_state_change_not_attribute_readback'}
    if raw is None:
        row.update(state='missing', origin='none', confirmation_reason='entity_missing_in_home_assistant')
        return row
    if type(raw) is not dict:
        row.update(collection_error='home_assistant_response_invalid', origin='none',
                   confirmation_reason='home_assistant_response_invalid')
        return row
    attributes = raw.get('attributes') if type(raw.get('attributes')) is dict else {}
    label = attributes.get('friendly_name')
    row['label'] = label[:64] if type(label) is str and SAFE_TEXT.fullmatch(label[:64]) else None
    state = scalar(raw.get('state'))
    for key in ('last_changed', 'last_updated', 'last_reported'):
        row[key] = raw[key] if stamp(raw.get(key)) is not None else None
    reported = row['last_reported'] or row['last_updated']
    reported_ts = stamp(reported)
    available = state in ('on', 'off')
    row.update(state=state, available=available, reported_at=reported,
               report_age_seconds=None if reported_ts is None else max(0, round(now - reported_ts)))
    try:
        contact = zigbee.contacts().get(zigbee.bindings().get(entity_id))
    except Exception:
        contact = None
        row.update(collection_error='zigbee_database_unavailable', confirmation_reason='zigbee_database_unavailable')
    if contact:
        seen = contact['last_seen']
        row['zigbee_device_type'] = contact['type']
        if seen is not None and seen <= now + 60:
            row.update(device_last_seen_at=datetime.datetime.fromtimestamp(seen, datetime.timezone.utc).isoformat(),
                       device_last_seen_age_seconds=max(0, round(now - seen)))
    if row['confirmation_reason']:
        return row
    changed = stamp(row['last_changed'])
    age = row['device_last_seen_age_seconds']
    if not available:
        reason = 'device_unavailable' if state == 'unavailable' else 'state_not_on_or_off'
    elif contact is None:
        reason = 'zigbee_device_not_in_database'
    elif age is None:
        reason = 'device_last_seen_missing'
    elif age > DEVICE_CONTACT_MAX_AGE:
        reason = 'device_contact_stale'
    elif changed is None:
        reason = 'state_change_time_unknown'
    elif seen + STATE_CHANGE_SKEW < changed:
        reason = 'no_device_contact_since_state_change'
    else:
        reason = None
    if reason:
        row['confirmation_reason'] = reason
        return row
    row.update(confirmation='device_contact_recent', measured_at=row['device_last_seen_at'], age_seconds=age,
               age_basis='zigbee2mqtt_device_last_seen')
    return row


def throttling_observation(row, producer_attributes, now):
    attrs = row['attributes']
    collected = producer_attributes.get('collected_at')
    collected_ts = stamp(collected)
    is_mask = row['entity_id'] == THROTTLING_ENTITY
    status_key = 'throttling_status' if is_mask else 'reading_status'
    value = row['state']
    valid_state = (type(value) is str and bool(THROTTLING_MASK.fullmatch(value))) if is_mask else value in ('on', 'off')
    known_clock = collected_ts is not None and collected_ts <= now
    fresh = known_clock and now - collected_ts <= THROTTLING_MAX_AGE
    if is_mask and (collected_ts is None or known_clock):
        saved = producer_attributes.get('last_observed_hex')
        last_mask = (value if valid_state else saved)
        if type(last_mask) is str and THROTTLING_MASK.fullmatch(last_mask):
            row['last_observation'] = {'value': last_mask, 'measured_at': collected if known_clock else None}
    if valid_state and attrs.get(status_key) == 'ok' and fresh:
        row.update(measured_at=collected, age_seconds=round(now - collected_ts), age_basis='producer_collected_at')
        return row

    if is_mask:
        for name in ('under_voltage_now', 'throttled_now', 'soft_temperature_limit_now'):
            if name in attrs:
                attrs[name] = None
    elif value in ('on', 'off'):
        row['last_home_assistant_state'] = value
    if not known_clock:
        reason = 'firmware_sample_time_unconfirmed'
    elif not fresh:
        reason = 'firmware_sample_stale'
    else:
        reason = 'firmware_sample_unavailable'
    if status_key in attrs and attrs[status_key] in (None, 'ok'):
        attrs[status_key] = reason
    row.update(state='unknown', available=False, meaning=None, collection_error=reason, measured_at=None,
               age_seconds=None, age_basis='producer_sample_time_unconfirmed')
    return row


def row_from(entity_id, rule, raw, now):
    row = {'entity_id': entity_id, 'label': rule['label'], 'state': None, 'unit': None, 'device_class': None,
           'meaning': None, 'attributes': {}, 'last_changed': None, 'last_updated': None, 'last_reported': None,
           'reported_at': None, 'report_age_seconds': None, 'measured_at': None, 'age_seconds': None,
           'age_basis': None, 'available': False, 'collection_error': None}
    if raw is None:
        row['state'] = 'missing'
        return row
    if type(raw) is not dict:
        row['collection_error'] = 'home_assistant_response_invalid'
        return row
    raw = work_computer_raw(entity_id, raw)
    attributes = raw.get('attributes') if type(raw.get('attributes')) is dict else {}
    state = scalar(raw.get('state'))
    for key in ('last_changed', 'last_updated', 'last_reported'):
        row[key] = raw[key] if stamp(raw.get(key)) is not None else None
    # last_reported moves on every report even when the value is unchanged: it is when Home Assistant last
    # received this entity. It only counts as a measurement time while the value is valid; an `unknown` or
    # `unavailable` report keeps its report time but has no measurement age (no observed_at fallback either).
    reported = row['last_reported'] or row['last_updated']
    reported_ts = stamp(reported)
    available = state not in UNAVAILABLE and state is not None
    device_class = attributes.get('device_class')
    device_class = device_class if type(device_class) is str and DEVICE_CLASS.fullmatch(device_class) else None
    meaning = None
    if entity_id.startswith('binary_sensor.') and device_class and available:
        meaning = (ON_MEANING if state == 'on' else OFF_MEANING if state == 'off' else {}).get(device_class)
    safe_attributes = {name: scalar(attributes.get(name)) for name in rule['attributes']}
    threshold = attributes.get('threshold')
    if ('threshold' in safe_attributes and PRESSURE_RULE_ENTITY.fullmatch(entity_id)
            and type(threshold) is str and PRESSURE_THRESHOLD.fullmatch(threshold)):
        safe_attributes['threshold'] = threshold
    if ('threshold' in safe_attributes and safe_attributes.get('rule_id') == MEMORY_PRESSURE_RULE
            and type(threshold) is str and threshold == MEMORY_PRESSURE_THRESHOLDS.get(entity_id)):
        safe_attributes['threshold'] = threshold
    measured_at = reported if available else None
    measured_ts = reported_ts if available else None
    basis = ('home_assistant_last_report' if reported_ts is not None else 'unknown') if available else 'no_valid_value'
    if entity_id in PRODUCER_CLOCKS:
        clock_attribute = PRODUCER_CLOCKS[entity_id]
        collected_at = safe_attributes.get(clock_attribute)
        if entity_id == ROUTER_INTERNET_ENTITY:
            # The WAN sensor carries the snapshot time even when its policy exports no attributes.
            collected_at = scalar(attributes.get(clock_attribute))
        collected_ts = stamp(collected_at)
        pressure_known = entity_id != MEMORY_PRESSURE_ENTITY or state in ('observed', 'measuring', 'partial')
        wan_known = entity_id != ROUTER_INTERNET_ENTITY or state in ('conectada', 'desconectada')
        if available and pressure_known and wan_known and collected_ts is not None and collected_ts <= now:
            measured_at, measured_ts, basis = collected_at, collected_ts, 'producer_collected_at'
        else:
            measured_at, measured_ts, basis = None, None, 'producer_sample_time_unconfirmed'
            if entity_id == ROUTER_INTERNET_ENTITY:
                available = False
    row.update(state=state, unit=scalar(attributes.get('unit_of_measurement')), device_class=device_class, meaning=meaning,
               reported_at=reported, report_age_seconds=None if reported_ts is None else max(0, round(now - reported_ts)),
               measured_at=measured_at, age_seconds=None if measured_ts is None else max(0, round(now - measured_ts)),
               age_basis=basis,
               available=available,
               attributes=safe_attributes)
    return throttling_observation(row, attributes, now) if entity_id in THROTTLING_ENTITIES else row


def describe(entity_id, rule, ha, now):
    try:
        raw = ha.state(entity_id)
    except Exception:
        row = row_from(entity_id, rule, {}, now)
        row.update(state=None, collection_error='home_assistant_unreachable')
        return row
    return row_from(entity_id, rule, raw, now)


def content(entity_id, rule, ha, now):
    """Upcoming calendar events or open todo items of a policy-allowed list."""
    kind = rule.get('content')
    if not kind:
        return None
    try:
        if kind == 'calendar_events':
            start = datetime.datetime.fromtimestamp(now, datetime.timezone.utc)
            raw = ha.calendar_events(entity_id, start.isoformat(), (start + datetime.timedelta(days=CALENDAR_DAYS)).isoformat())
            events = raw if type(raw) is list else []
            return {'kind': kind, 'days': CALENDAR_DAYS, 'truncated': len(events) > MAX_EVENTS,
                    'events': [{'summary': text(e.get('summary')), 'start': when(e.get('start')), 'end': when(e.get('end'))}
                               for e in events[:MAX_EVENTS] if type(e) is dict]}
        raw = ha.todo_items(entity_id)
        body = (raw or {}).get('service_response', raw) if type(raw) is dict else {}
        items = ((body or {}).get(entity_id) or {}).get('items') if type(body) is dict else None
        items = items if type(items) is list else []
        return {'kind': kind, 'truncated': len(items) > MAX_ITEMS,
                'items': [{'summary': text(i.get('summary')), 'status': scalar(i.get('status')), 'due': when(i.get('due'))}
                          for i in items[:MAX_ITEMS] if type(i) is dict]}
    except Exception:
        return {'kind': kind, 'collection_error': 'content_unavailable'}


def matches(entity_id, rule, domain, search):
    if domain and entity_id.split('.')[0] != domain:
        return False
    if not search:
        return True
    haystack = (entity_id + ' ' + rule['label']).casefold()
    return all(word in haystack for word in search.split())


def utc(epoch):
    return datetime.datetime.fromtimestamp(epoch, datetime.timezone.utc).isoformat()


def history_value(raw, entity=None):
    if type(raw) is not str:
        return 'unknown', None
    if WORK_COMPUTER.fullmatch(entity or ''):
        return ((raw, None) if raw in ('unavailable', 'unknown') else ('observed', raw)
                if raw in WORK_COMPUTER_STATES and raw not in UNAVAILABLE else ('withheld', None))
    if raw in METER_STATUS.get(entity, ()):
        return 'observed', raw
    if entity in METER_HISTORY and (re.fullmatch(r'\d{2}:\d{2}:\d{2}', raw) or (len(raw) <= 40 and 'T' in raw and stamp(raw) is not None)):
        return 'observed', raw
    if raw in ('on', 'off'):
        return 'observed', raw
    if raw == 'unavailable':
        return 'unavailable', None
    if raw == 'unknown':
        return 'unknown', None
    if len(raw) <= 32 and re.fullmatch(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?', raw):
        value = float(raw)
        if abs(value) < 1e15:
            return 'observed', value
    return 'withheld', None


def history_coverage(start, end, oldest, incomplete=False, error=None):
    """Recorder intervals express retained state continuity, not sampling uptime."""
    boundary = max(start, oldest) if oldest is not None else end
    missing = []
    if error:
        missing.append({'start': utc(start), 'end': utc(end), 'reason': error})
    elif boundary > start:
        missing.append({'start': utc(start), 'end': utc(boundary), 'reason':
                        'no_retained_transition_or_initial_state' if oldest is None else 'no_initial_state_returned'})
    return {
        'interval_basis': 'state_carried_forward_from_retained_transition_or_initial_state',
        'covered_intervals': ([{'start': utc(boundary), 'end': utc(end)}]
                              if not error and not incomplete and oldest is not None else []),
        'uncovered_intervals': missing,
        'coverage_complete': not error and not incomplete and oldest is not None and boundary == start,
        'oldest_returned_transition_at': utc(oldest) if oldest is not None and oldest > start else None,
        'oldest_retained_record_at': None,
        'oldest_retained_record_reason': 'recorder_period_api_does_not_expose_retention_boundary',
        'retention_cause': None,
        'unlocalized_coverage_reason': 'history_rows_incomplete' if incomplete else None,
    }


def history_view(args, policy, ha, now):
    base = {'source': 'home_assistant.recorder', 'observed_at': utc(now), 'automatic_retry': False,
            'coverage': ['retained_state_transitions', 'attributes_and_free_text_withheld', 'durations_within_observed_window']}
    try:
        need(type(args) is dict and args.get('host') == 'raspberry'
             and set(args) <= {'host', 'entity_id', 'days', 'window_minutes', 'window_end', 'offset', 'page_size', 'expected_digest'},
             'parameters_refused')
        entity = args.get('entity_id')
        need(type(entity) is str and (entity in policy['entities'] or entity in METER_HISTORY), 'entity_not_registered')
        need(entity in METER_HISTORY or entity.split('.')[0] in HISTORY_DOMAINS, 'history_domain_refused')
        need(policy['enabled'] and not policy['revoked'], 'state_reading_disabled')
        days, offset, size = args.get('days', 7), args.get('offset', 0), args.get('page_size', HISTORY_PAGE)
        minutes = args.get('window_minutes', 30)
        need('window_minutes' not in args or (type(minutes) is int and minutes == 30 and 'days' not in args),
             'parameters_refused')
        need(type(days) is int and 1 <= days <= 7 and type(offset) is int and 0 <= offset <= MAX_HISTORY_RECORDS
             and type(size) is int and 1 <= size <= 100, 'parameters_refused')
        end = stamp(args['window_end']) if 'window_end' in args else now
        need(end is not None and now - 900 <= end <= now, 'invalid_window_end')
        digest_arg = args.get('expected_digest')
        need(digest_arg is None or (type(digest_arg) is str and re.fullmatch(r'[0-9a-f]{64}', digest_arg)), 'parameters_refused')
        need(not offset or ('window_end' in args and digest_arg), 'page_anchor_required')
    except Refused as error:
        return dict(base, state='refused', reason=str(error), collection_error=None)
    start = end - (minutes * 60 if 'window_minutes' in args else days * 86400)
    start_iso, end_iso = utc(start), utc(end)
    base.update(entity_id=entity, window_start=start_iso, window_end=end_iso)
    try:
        data = ha.history(entity, start_iso, end_iso)
        if type(data) is not list or len(data) > 1 or (data and type(data[0]) is not list):
            raise ValueError('invalid_history_response')
        records = data[0] if data else []
        if len(records) > MAX_HISTORY_RECORDS:
            return dict(base, state='unavailable', collection_error='history_record_limit', transitions=[],
                        interval_coverage=history_coverage(start, end, None, error='history_record_limit'))
    except Exception:
        return dict(base, state='unavailable', collection_error='recorder_unavailable', transitions=[],
                    interval_coverage=history_coverage(start, end, None, error='recorder_unavailable'))

    rows = []
    partial = False
    durations = {'observed': 0, 'unavailable': 0, 'unknown': 0, 'withheld': 0}
    previous_at = None
    for record in records:
        if type(record) is not dict or record.get('entity_id', entity) != entity:
            partial = True
            continue
        at = stamp(record.get('last_changed'))
        if at is None or at > end or (previous_at is not None and at < previous_at):
            partial = True
            continue
        if at < start and previous_at is not None:
            partial = True
            continue
        clipped = max(start, at)
        previous_at = at
        state, value = history_value(record.get('state'), entity)
        # Withheld records may be different source values, even if their projections match.
        if rows and state != 'withheld' and (rows[-1]['state'], rows[-1]['value']) == (state, value):
            continue
        rows.append({'at': utc(clipped), 'source_timestamp': utc(at) if at > start else None,
                     'time_basis': 'recorded_transition' if at > start else 'window_boundary',
                     'state': state, 'value': value})
    missing_duration = (stamp(rows[0]['at']) - start) if rows else end - start
    offline_transitions = 0
    for index, row in enumerate(rows):
        next_at = stamp(rows[index + 1]['at']) if index + 1 < len(rows) else end
        durations[row['state']] += next_at - stamp(row['at'])
        if row['state'] == 'unavailable' and index and rows[index - 1]['state'] == 'observed':
            offline_transitions += 1
    digest = hashlib.sha256(json.dumps([entity, start_iso, end_iso, rows], sort_keys=True).encode()).hexdigest()
    if digest_arg is not None and digest_arg != digest:
        return dict(base, state='refused', reason='history_window_changed_restart_pagination', collection_error=None)
    next_offset = offset + size if offset + size < len(rows) else None
    state = 'partial' if partial or (rows and missing_duration > 0) else 'observed' if rows else 'empty'
    return dict(base, state=state,
                collection_error='history_rows_incomplete' if partial else None,
                interval_coverage=history_coverage(start, end, stamp(rows[0]['at']) if rows else None, incomplete=partial),
                transitions=rows[offset:offset + size], total=len(rows), offset=offset, next_offset=next_offset, digest=digest,
                latest=rows[-1] if rows else None, no_coverage_seconds=round(missing_duration, 3),
                unavailable_transitions=None if partial else offline_transitions,
                duration_seconds={key: None if partial else round(value, 3) for key, value in durations.items()})


# Internal, not listed to clients: the infrastructure route asks for the Recorder transitions of three fixed entities in
# short windows anchored on the decisions their own Node-RED flows persisted (flow_proofs). States are closed vocabularies.
FLOW_EVIDENCE_TOOL = 'ha_flow_evidence_read'
ALARM_STATES = ('disarmed', 'armed_home', 'armed_away', 'armed_night', 'armed_vacation', 'armed_custom_bypass',
                'arming', 'disarming', 'pending', 'triggered')
SWITCH_STATES = ('on', 'off')
FLOW_EVIDENCE = {
    'alarm': ('alarm_control_panel.security_panel', ALARM_STATES, 120, 900),
    'garage_relay': ('switch.rele_acionador_portao', SWITCH_STATES, 30, 60),
    'zigbee_outage': ('binary_sensor.zigbee2mqtt_bridge_connection_state', SWITCH_STATES, 900, 120),
    'zigbee_recovery': ('binary_sensor.zigbee2mqtt_bridge_connection_state', SWITCH_STATES, 900, 120),
}


def flow_evidence_view(args, ha, now):
    base = {'source': 'home_assistant.recorder', 'observed_at': utc(now), 'automatic_retry': False,
            'coverage': ['fixed_entities_only', 'windows_anchored_on_persisted_flow_decisions', 'closed_state_vocabulary']}
    anchors = args.get('anchors') if type(args) is dict else None
    if (type(args) is not dict or set(args) != {'host', 'anchors'} or args.get('host') != 'raspberry' or type(anchors) is not dict
            or not anchors or set(anchors) - set(FLOW_EVIDENCE)
            or any(type(v) not in (int, float) or not now - 7 * 86400 <= v <= now + 5 for v in anchors.values())):
        return dict(base, state='refused', reason='parameters_refused')
    out = {}
    for name, anchor in sorted(anchors.items()):
        entity, vocabulary, before, after = FLOW_EVIDENCE[name]
        start, end = anchor - before, min(anchor + after, now)
        row = {'entity_role': name, 'window_start': utc(start), 'window_end': utc(end), 'transitions': []}
        try:
            data = ha.history(entity, utc(start), utc(end))
            records = data[0] if type(data) is list and data and type(data[0]) is list else []
        except Exception:
            out[name] = dict(row, state='unavailable', collection_error='recorder_unavailable')
            continue
        for record in records[:200]:
            at = stamp(record.get('last_changed')) if type(record) is dict else None
            raw = record.get('state') if type(record) is dict else None
            if at is None:
                continue
            state = raw if raw in vocabulary else 'unavailable' if raw == 'unavailable' else 'unknown' if raw == 'unknown' else 'withheld'
            row['transitions'].append({'at': utc(max(at, start)), 'ts': max(at, start), 'state': state,
                                       'time_basis': 'recorded_transition' if at > start else 'window_boundary'})
        out[name] = dict(row, state='observed' if row['transitions'] else 'empty', collection_error=None)
    return dict(base, state='observed', evidence=out)


# This fixed projection is internal to infrastructure_read. The generic state
# and history tools still exclude presence domains.
LOCATION_EVIDENCE_TOOL = 'ha_location_evidence_read'
LOCATION_ROLES = ('resident_primary', 'resident_secondary')
LOCATION_SOURCES = {'Home Assistant App': 'companion_app', 'iCloud': 'icloud'}
LOCATION_SELECTION_REASONS = frozenset((
    'first_source', 'fresh_location', 'reliable_coordinates', 'materially_newer',
    'better_accuracy_within_tie', 'newer_with_equal_accuracy', 'valid_state',
))


def location_time(value, now):
    try:
        at = stamp(value) if type(value) is str and len(value) <= 40 else None
    except (OverflowError, OSError, ValueError):
        return None
    # An unseeded iCloud binding uses the Unix epoch as its sentinel.
    return at if at is not None and 946684800 <= at <= now + 60 else None


def location_limit(value, minimum, maximum):
    return value * 60 if type(value) in (int, float) and minimum <= value <= maximum else None


def location_attributes(raw):
    return raw['attributes'] if type(raw) is dict and type(raw.get('attributes')) is dict else {}


def location_availability(raw):
    state = raw.get('state') if type(raw) is dict else None
    if state == 'unavailable':
        return 'unavailable'
    return 'available' if type(state) is str and state and state not in UNAVAILABLE else 'unknown'


def location_number(value):
    try:
        number = float(value) if type(value) in (int, float, str) else None
    except (ValueError, OverflowError):
        number = None
    return number if number is not None and math.isfinite(number) else None


def location_has_coordinates(attrs):
    lat, lon = (location_number(attrs.get(key)) for key in ('latitude', 'longitude'))
    return lat is not None and lon is not None and abs(lat) <= 90 and abs(lon) <= 180 and (lat != 0 or lon != 0)


def location_millis(value):
    # Node-RED parses the same ISO clocks with Date.parse (millisecond resolution).
    return int(value * 1000) if value is not None else None


def location_source(raw, role, label, canonical, position_limit, report_limit, now):
    attrs = location_attributes(raw)
    bound = attrs.get('binding_role') == role
    availability = location_availability(raw)
    if not bound and availability != 'unavailable':
        availability = 'unknown'
    position = location_time(attrs.get('location_observed_at'), now) if bound else None
    reported = location_time(attrs.get('source_reported_at'), now) if bound else None
    candidates = canonical.get('location_sources')
    quality = None
    if type(candidates) is list and len(candidates) <= 2:
        for item in candidates:
            if (type(item) is dict and item.get('name') == label
                    and location_millis(location_time(item.get('location_observed_at'), now)) == location_millis(position)
                    and location_millis(location_time(item.get('last_updated'), now)) == location_millis(reported)):
                quality = item.get('reliable_coordinates')
    if availability != 'available':
        reason = 'source_unavailable' if availability == 'unavailable' else 'source_state_unconfirmed'
    elif position is None or reported is None:
        reason = 'position_timestamp_unconfirmed' if position is None else 'source_report_timestamp_unconfirmed'
    elif position_limit is None or report_limit is None:
        reason = 'location_policy_unconfirmed'
    elif now - position > position_limit:
        reason = 'position_expired'
    elif now - reported > report_limit:
        reason = 'source_report_expired'
    elif not location_has_coordinates(attrs):
        reason = 'position_unusable'
    elif quality is not True:
        reason = 'position_unreliable' if quality is False else 'position_quality_unconfirmed'
    else:
        reason = 'within_position_and_report_limits'
    ineligible = {'source_unavailable', 'position_expired', 'source_report_expired', 'position_unusable', 'position_unreliable'}
    return {'availability': availability, 'location_observed_at': utc(position) if position else None,
            'position_time_basis': ('icloud_binding_observation' if label == 'iCloud' else 'ha_location_change') if position else 'unknown',
            'source_reported_at': utc(reported) if reported else None,
            'position_age_seconds': round(max(0, now - position), 3) if position else None,
            'source_report_age_seconds': round(max(0, now - reported), 3) if reported else None,
            'position_limit_seconds': position_limit, 'source_report_limit_seconds': report_limit,
            'eligibility': ('eligible' if reason == 'within_position_and_report_limits' else
                            'ineligible' if reason in ineligible else 'unknown'),
            'eligibility_reason': reason}


def location_decision(raw, role, now):
    attrs = location_attributes(raw)
    label, reason = attrs.get('selected_location_source'), attrs.get('selection_reason')
    reported = location_time(raw.get('last_updated'), now) if type(raw) is dict else None
    position = location_time(attrs.get('location_observed_at'), now)
    if (attrs.get('binding_role') != role or attrs.get('decision_owner') != 'node_red'
            or type(attrs.get('selection_policy_version')) is not int or attrs['selection_policy_version'] != 1
            or type(label) is not str or label not in LOCATION_SOURCES or reported is None):
        return {'evidence': 'unknown', 'selected_source': 'unknown', 'reported_at': None,
                'location_observed_at': None, 'valid_position_at_publication': None,
                'gps_position_published': None, 'reason': 'canonical_publication_unconfirmed'}
    fresh = attrs.get('location_fresh')
    valid = fresh if type(fresh) is bool else None
    if valid:
        valid = position is not None and location_availability(raw) == 'available'
    return {'evidence': 'nodered_publication_observed_in_ha', 'selected_source': LOCATION_SOURCES[label],
            'reported_at': utc(reported), 'location_observed_at': utc(position) if position else None,
            'valid_position_at_publication': valid, 'gps_position_published': (
                valid and attrs.get('source_type') == 'gps' and location_has_coordinates(attrs) if valid is not None else None),
            'reason': reason if type(reason) is str and reason in LOCATION_SELECTION_REASONS else 'unknown'}


def location_evidence_view(ha, clock):
    deadline = time.monotonic() + 8

    def read(entity):
        if time.monotonic() >= deadline:
            return None
        try:
            return ha.state(entity)
        except (OSError, ValueError):
            return None

    rows = {}
    for role in LOCATION_ROLES:
        # Only the existing aliases are read. No caller-supplied selectors.
        suffix = role.removeprefix('resident_')
        canonical = read(f'device_tracker.{role}_location')
        sources = {label: read(f'device_tracker.mobile_{suffix}_source_{index}')
                   for index, label in enumerate(LOCATION_SOURCES, 1)}
        rows[role] = canonical, sources
    now = clock()
    participants = {}
    for role, (canonical, sources) in rows.items():
        decision = location_decision(canonical, role, now)
        attrs = location_attributes(canonical) if decision['evidence'] != 'unknown' else {}
        position_limit = location_limit(attrs.get('location_fresh_minutes'), 1, 120)
        report_limit = location_limit(attrs.get('source_report_fresh_minutes'), 5, 1440)
        participants[role] = {'decision': decision, 'sources': {
            LOCATION_SOURCES[label]: location_source(raw, role, label, attrs, position_limit, report_limit, now)
            for label, raw in sources.items()}}
    complete = all(row['decision']['evidence'] != 'unknown' and row['decision']['reason'] != 'unknown'
                   and all(source['eligibility'] != 'unknown' for source in row['sources'].values())
                   for row in participants.values())
    any_evidence = any(row['decision']['evidence'] != 'unknown' or
                       any(source['availability'] != 'unknown' for source in row['sources'].values())
                       for row in participants.values())
    return {'state': 'observed' if complete else 'partial' if any_evidence else 'unknown',
            'source': 'home_assistant_fixed_location_projection', 'observed_at': utc(now),
            'collection_error': None if complete else 'location_evidence_incomplete', 'roles': participants,
            'coverage': ['fixed_aliases_only', 'source_eligibility_at_read_time', 'decision_from_existing_publication',
                         'position_clock_independent_of_report_or_mqtt', 'no_provider_refresh_or_authentication']}


def handle(request, policy, ha, clock=time.time, zigbee=None, sources=None):
    now = clock()
    zigbee = ZigbeeSources() if zigbee is None else zigbee
    policy = public_policy(policy)
    base = {'source': 'fixed_home_assistant_state_broker', 'observed_at': now, 'automatic_retry': False,
            'coverage': ['live_home_assistant_rest_state', 'registered_entities_only', 'read_only_no_actuation',
                         'not_device_functional_proof']}
    try:
        need(type(request) is dict and set(request) == {'name', 'arguments'}, 'request_refused')
        args = request['arguments']
        if request['name'] == HISTORY_TOOL:
            return history_view(args, policy, ha, now)
        if request['name'] == FLOW_EVIDENCE_TOOL:
            need(policy['enabled'] and not policy['revoked'], 'state_reading_disabled')
            return flow_evidence_view(args, ha, now)
        if request['name'] == LOCATION_EVIDENCE_TOOL:
            need(args == {'host': 'raspberry'}, 'parameters_refused')
            need(policy['enabled'] and not policy['revoked'], 'state_reading_disabled')
            return location_evidence_view(ha, clock)
        need(request['name'] == TOOL, 'parameters_refused')
        need(type(args) is dict and args.get('host') == 'raspberry'
             and set(args) <= {'host', 'entity_id', 'entity_ids', 'domain', 'search', 'offset', 'page_size', 'view', 'status'},
             'parameters_refused')
        view = args.get('view')
        need(view in (None, 'coverage'), 'parameters_refused')
        need(view == 'coverage' or args.get('status') is None, 'parameters_refused')
        need(view is None or (args.get('entity_id') is None and args.get('entity_ids') is None), 'parameters_refused')
        need(args.get('status') is None or args['status'] in COVERAGE_STATUS, 'parameters_refused')
        ids = args.get('entity_ids')
        need(ids is None or (type(ids) is list and 0 < len(ids) <= MAX_IDS and all(type(i) is str for i in ids)
                             and len(set(ids)) == len(ids)), 'parameters_refused')
        need(ids is None or all(i in policy['entities'] or ACTUATOR.fullmatch(i) for i in ids), 'entity_not_registered')
        need(args.get('offset') is None or (type(args['offset']) is int and 0 <= args['offset'] <= MAX_ENTITIES), 'parameters_refused')
        need(args.get('page_size') is None or (type(args['page_size']) is int and 1 <= args['page_size'] <= MAX_PAGE),
             'parameters_refused')
        single = args.get('entity_id')
        need(single is None or single in policy['entities'] or (type(single) is str and ACTUATOR.fullmatch(single)),
             'entity_not_registered')
        actuators = [i for i in ([single] if single else []) + list(ids or []) if ACTUATOR.fullmatch(i)]
        # Lights and switches are never listed: only exact ids, alone (no domain, search or paging).
        need(not actuators or not any(args.get(k) is not None for k in ('domain', 'search', 'offset')), 'parameters_refused')
        need(args.get('domain') is None or args['domain'] in READ_DOMAINS
             or (view == 'coverage' and type(args['domain']) is str and re.fullmatch(r'[a-z_]{1,32}', args['domain'])),
             'parameters_refused')
        need(args.get('search') is None or (type(args['search']) is str and SEARCH.fullmatch(args['search'])),
             'parameters_refused')
        need(policy['enabled'] and not policy['revoked'], 'state_reading_disabled')
        for entity_id in actuators:
            reason = actuator_registered(entity_id, zigbee)
            need(reason is None, reason)
    except Refused as error:
        return dict(base, state='refused', reason=str(error), collection_error=None)
    entities = policy['entities']
    if view == 'coverage':
        return coverage_view(args, policy, ha, now, zigbee, CoverageSources() if sources is None else sources)
    if actuators and single:
        try:
            raw = ha.state(single)
        except Exception:
            row = actuator_row(single, {}, zigbee, now)
            row.update(state=None, collection_error='home_assistant_unreachable', confirmation_reason='home_assistant_unreachable')
            return dict(base, state='unknown', entities=[row], total=1, truncated=False, collection_error=row['collection_error'])
        row = actuator_row(single, raw, zigbee, now)
        # The Home Assistant value was read; a missing Zigbee source only leaves it unconfirmed.
        return dict(base, state='observed', entities=[row], total=1, truncated=False, collection_error=row['collection_error'])
    if args.get('entity_id'):
        entity_id = args['entity_id']
        row = describe(entity_id, entities[entity_id], ha, now)
        extra = content(entity_id, entities[entity_id], ha, now)
        if extra is not None:
            row['content'] = extra
        failed = bool(row['collection_error'])
        return dict(base, state='unknown' if failed else 'observed', entities=[row], total=1, truncated=False,
                    collection_error=row['collection_error'])
    search = (args.get('search') or '').casefold().strip()
    if args.get('entity_ids'):
        keys = sorted(args['entity_ids'])
    else:
        keys = sorted(k for k, rule in entities.items() if matches(k, rule, args.get('domain'), search))
    domains = {}
    for key in entities:
        domains[key.split('.')[0]] = domains.get(key.split('.')[0], 0) + 1
    try:
        listing = ha.states()
        need(type(listing) is list, 'home_assistant_response_invalid')
    except Exception:
        return dict(base, state='unknown', entities=[], total=len(keys), truncated=False, domains=domains,
                    collection_error='home_assistant_unreachable')
    live = {s.get('entity_id'): s for s in listing if type(s) is dict}
    offset, size = args.get('offset') or 0, args.get('page_size') or MAX_ROWS
    rows = [actuator_row(key, live.get(key), zigbee, now) if ACTUATOR.fullmatch(key) else
            row_from(key, entities[key], live.get(key), now) for key in keys[offset:offset + size]]
    end = offset + size
    # Each page is its own live read; capture_id changes when the exposed set or the filter result changes.
    partial = 'zigbee_database_unavailable' if any('origin' in r and r['collection_error'] for r in rows) else None
    capture = hashlib.sha256(('\n'.join(keys) + '|' + json.dumps(policy.get('generated'), sort_keys=True)).encode()).hexdigest()[:16]
    return dict(base, state='observed', entities=rows, total=len(keys), truncated=end < len(keys), offset=offset,
                page_size=size, next_offset=end if end < len(keys) else None, capture_id=capture,
                domains=domains, collection_error=partial)


def main():
    raw = sys.stdin.buffer.readline(MAX_REQUEST + 1)
    try:
        need(0 < len(raw) <= MAX_REQUEST and raw.endswith(b'\n'), 'request_refused')
        request = json.loads(raw)
        result = handle(request, load_policy(), HomeAssistant(read_token()))
    except Refused as error:
        result = {'state': 'refused', 'reason': str(error), 'collection_error': None, 'automatic_retry': False}
    except Exception:
        result = {'state': 'unknown', 'collection_error': 'broker_failure', 'automatic_retry': False}
    sys.stdout.write(json.dumps(result, sort_keys=True, ensure_ascii=False) + '\n')
    sys.stdout.flush()


if __name__ == '__main__':
    main()
