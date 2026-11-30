"""Read bounded Zigbee and Node-RED records. Only projected fields leave the broker."""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import time
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

ROOT = Path('/mnt/data/docker')
DEVICE_NAME = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\Z')
HARDWARE_ALIAS = re.compile(r'(?:0x)?[a-f0-9]{16}|(?:[a-f0-9]{2}-){5,7}[a-f0-9]{2}', re.I)
FLOW_ID = re.compile(r'[a-z0-9_]{1,96}\Z')
LOG_START = re.compile(r'^\[?(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.\d+)?\]?\s+(?:error|warning|warn|info):\s+(?:z2m|zh):', re.I)
LOG_CODES = {
    'MAC_NO_ACK': 'mac_no_ack', 'NWK_NO_ROUTE': 'nwk_no_route',
    'MAC_NO_CHANNEL_ACCESS': 'mac_no_channel_access', 'Interview failed': 'interview_failed',
    'Failed to configure': 'configure_failed', 'left the network': 'device_left',
    'joined the network': 'device_joined', 'announced itself': 'device_announcement',
}
ERROR_CODES = frozenset((
    'repository_dependency_update_failed', 'repository_dependency_validation_failed',
    'codex_registry_lookup_failed', 'service_unavailable', 'switch_operator',
    'icloud_provider_unavailable', 'unsupported_icloud_core_version', 'security_scan_failed',
    'execution_error', 'unavailable', 'authentication', 'timeout', 'connection_refused',
    'connection_reset', 'permission_denied', 'disk_full', 'invalid_configuration',
    'database_locked', 'setup_retry', 'MAC_NO_ACK', 'NWK_NO_ROUTE', 'MAC_NO_CHANNEL_ACCESS',
    'zigbee_route_unconfirmed', 'zigbee_component_unavailable', 'zigbee_network_unavailable',
    'zigbee_component_recovery_route_pending',
))
TABS = 'nodered/flows.json'
INDEX = 'nodered/.notification-diagnostics.json'
ZIGBEE_CONTEXT = 'nodered/context/monitoramento_zigbee_tab/flow.json'


def stamp(value):
    if type(value) is not str:
        return None
    try:
        parsed = dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
        return parsed.timestamp() if parsed.tzinfo else None
    except (ValueError, OverflowError):
        return None


def utc(value):
    return dt.datetime.fromtimestamp(value, dt.timezone.utc).isoformat()


def epoch_ms(value, now):
    return value / 1000 if type(value) in (int, float) and 0 < value <= now * 1000 else None


def fixed_read(path, limit, tail=False):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('fixed_source_not_regular')
        if info.st_size > limit and not tail:
            raise ValueError('fixed_source_limit')
        clipped = info.st_size > limit
        if clipped:
            os.lseek(fd, info.st_size - limit, os.SEEK_SET)
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            data = stream.read(limit + 1)
        if len(data) > limit:
            raise ValueError('fixed_source_changed')
        text = data.decode('utf8')
        return text.partition('\n')[2] if clipped else text, clipped
    finally:
        os.close(fd)


def json_file(path, limit):
    return json.loads(fixed_read(path, limit)[0])


def safe_source(root, relative, limit, shape=dict):
    try:
        data = json_file(root / relative, limit)
        if type(data) is not shape:
            raise ValueError('source_shape')
        return data
    except (OSError, ValueError):
        return None


def page(rows, args, window_end):
    offset, size = args.get('offset', 0), args.get('page_size', 20)
    digest = hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()
    if args.get('expected_digest', digest) != digest:
        return {'state': 'refused', 'reason': 'source_changed_restart_pagination'}
    return {'items': rows[offset:offset + size], 'offset': offset, 'total': len(rows),
            'next_offset': offset + size if offset + size < len(rows) else None,
            'digest': digest, 'window_end': utc(window_end)}


def flow_errors(root, args, end):
    tabs = safe_source(root, TABS, 8 * 1024 * 1024, list)
    if tabs is None:
        return {'state': 'unavailable', 'collection_error': 'flows_inventory_unavailable', 'items': []}
    index = safe_source(root, INDEX, 65536)
    records = index.get('records') if index and index.get('schema_version') == 1 else None
    observed = stamp(index.get('observed_at')) if index else None
    valid = type(records) is list and observed is not None
    history = {}
    for record in records[:32] if valid else []:
        if type(record) is not dict:
            continue
        timestamp = stamp(record.get('observed_at'))
        context, error = record.get('context'), record.get('error')
        if timestamp is None or not end - 86400 <= timestamp <= end or type(context) is not dict or type(error) is not dict:
            continue
        flow = context.get('flow')
        reasons = error.get('reason_codes')
        if type(flow) is not str or not FLOW_ID.fullmatch(flow):
            continue
        if flow not in history or timestamp > history[flow][0]:
            codes = sorted({code for code in reasons if type(code) is str and code in ERROR_CODES}) if type(reasons) is list else []
            history[flow] = timestamp, codes or ['error_unclassified']
    search = args.get('search', '').casefold()
    rows = []
    for tab in tabs:
        if type(tab) is not dict or tab.get('type') != 'tab':
            continue
        key = tab.get('id')
        label = tab.get('label')
        if type(key) is not str or not FLOW_ID.fullmatch(key) or type(label) is not str:
            continue
        if search not in (key + ' ' + label).casefold():
            continue
        error = history.get(key)
        rows.append({'flow_id': key, 'enabled': tab.get('disabled') is not True,
                     'latest_error': {'at': utc(error[0]), 'codes': error[1]} if error else None,
                     'error_state': 'observed' if error else 'unknown'})
    envelope = page(sorted(rows, key=lambda row: row['flow_id']), args, end)
    return {'state': ('observed' if rows else 'empty') if valid else 'partial',
            'collection_error': None if valid else 'flow_error_index_unavailable',
            'source_timestamp': utc(observed) if observed is not None and observed <= end else None,
            'age_seconds': round(end - observed, 1) if observed is not None and observed <= end else None,
            'coverage': ['versioned_tab_inventory', 'sanitized_recent_index_budget_32', 'absence_not_proof_of_no_errors'],
            **envelope}


def device_inventory(root):
    # This projection accepts the block-form device mapping written by Zigbee2MQTT.
    # Other YAML forms (includes, aliases, inline objects) are unavailable.
    raw, _ = fixed_read(root / 'zigbee2mqtt/configuration.yaml', 65536)
    block = re.search(r'^devices:[ \t]*\n((?:[ \t].*\n|\n)*)', raw + '\n', re.M)
    if not block:
        raise ValueError('registered_devices_unavailable')
    registered = {}
    address = None
    for line in block[1].splitlines():
        if line.startswith('  ') and not line.startswith('   '):
            match = re.fullmatch(r"""  (['"]?)(0x[0-9a-f]{16})\1:[ \t]*""", line)
            if not match:
                raise ValueError('unsupported_zigbee_device_entry')
            address = match[2]
        if line.startswith('    friendly_name:'):
            match = re.fullmatch(r"""    friendly_name: (['"]?)([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\1[ \t]*""", line)
            if address and match and not HARDWARE_ALIAS.fullmatch(match[2]):
                registered[address] = match[2]
    raw, _ = fixed_read(root / 'zigbee2mqtt/database.db', 1024 * 1024)
    database = [json.loads(line) for line in raw.splitlines() if line.strip()]
    return registered, {row.get('ieeeAddr'): row for row in database if type(row) is dict}


def device_log(root, device, end, zone):
    folders = root / 'zigbee2mqtt/log'
    paths = sorted(folders.iterdir(), reverse=True)[:12]
    rows = []
    partial = False
    for directory in paths:
        if not re.fullmatch(r'\d{4}-\d\d-\d\d\.\d\d-\d\d-\d\d', directory.name) or directory.is_symlink():
            continue
        try:
            raw, clipped = fixed_read(directory / 'log.log', 65536, tail=True)
        except (OSError, ValueError):
            partial = True
            continue
        partial |= clipped
        quoted = re.compile(r"['\"]" + re.escape(device) + r"['\"]")
        for line in raw.splitlines():
            match = LOG_START.match(line)
            if match is None or not quoted.search(line):
                continue
            try:
                local = dt.datetime.fromisoformat(match[1] + 'T' + match[2])
            except ValueError:
                partial = True
                continue
            at = local.replace(tzinfo=zone).timestamp()
            if not end - 86400 <= at <= end:
                continue
            code = next((code for message, code in LOG_CODES.items() if message in line), 'device_log_unclassified')
            rows.append({'at': utc(at), 'code': code})
    return sorted(rows, key=lambda row: row['at'], reverse=True)[:1000], partial or len(rows) > 1000


def zigbee(root, args, end):
    try:
        names, database = device_inventory(root)
    except Exception:
        return {'state': 'unavailable', 'collection_error': 'zigbee_registry_unavailable', 'items': []}
    name = args.get('device')
    if name and name not in names.values():
        return {'state': 'refused', 'reason': 'zigbee_device_not_registered'}
    if args.get('view') == 'logs':
        try:
            timezone = ZoneInfo(os.environ.get('ZIGBEE_LOG_TZ', 'UTC'))
            rows, partial = device_log(root, name, end, timezone)
        except ZoneInfoNotFoundError:
            return {'state': 'unavailable', 'collection_error': 'zigbee_log_timezone_unavailable', 'items': []}
        except OSError:
            return {'state': 'unavailable', 'collection_error': 'zigbee_logs_unavailable', 'items': []}
        return {'state': 'partial' if partial else 'observed' if rows else 'empty',
                'coverage': ['recent_rotated_logs', 'exact_quoted_device_only', 'closed_event_codes'],
                **page(rows, args, end)}
    state = safe_source(root, 'zigbee2mqtt/state.json', 1048576)
    context = safe_source(root, ZIGBEE_CONTEXT, 1048576)
    paths = (context or {}).get('zigbee_paths_v1') or {}
    incidents = (context or {}).get('zigbee_component_incidents_v1') or {}
    outages = (context or {}).get('zigbee_component_outages_v1') or {}
    rows = []
    for address, label in sorted(names.items(), key=lambda item: item[1]):
        if name and label != name or args.get('search', '').casefold() not in label.casefold():
            continue
        original = database.get(address, {})
        via = paths.get(address, {})
        availability = incidents.get(label, {})
        last_seen = epoch_ms(original.get('lastSeen'), end)
        map_time = epoch_ms(via.get('observed_at'), end)
        signal = (state or {}).get(address, {}).get('linkquality')
        kind = original.get('type')
        power = original.get('powerSource')
        offline = availability.get('offline')
        reported = stamp(availability.get('last_seen_at')) or epoch_ms(availability.get('last_seen_at'), end)
        recorded_outages = outages.get(label)
        recent_outages = [record for record in recorded_outages if isinstance(record, dict)
                          and end - 86400 <= (stamp(record.get('start')) or 0) <= end] if type(recorded_outages) is list else None
        rows.append({'device': label, 'type': kind if kind in ('Router', 'EndDevice') else None,
                     'power': power if power in ('Battery', 'Mains (single phase)', 'Mains (3 phase)', 'DC Source') else None,
                     'last_seen_at': utc(last_seen) if last_seen is not None else None,
                     'availability': ('offline' if offline else 'online') if type(offline) is bool and reported and reported <= end else 'unknown',
                     'availability_observed_at': utc(reported) if reported and reported <= end else None,
                     'linkquality': signal if type(signal) is int and 0 <= signal <= 255 else None,
                     'linkquality_measured_at': None,
                     'retained_outages_24h': len(recent_outages) if recent_outages is not None else None,
                     'outages_7d': None,
                     'area': None,
                     'route': [names[hop] for hop in via.get('path', []) if hop in names],
                     'map_observed_at': utc(map_time) if map_time is not None else None,
                     'map_age_seconds': round(end - map_time, 1) if map_time is not None else None})
    return {'state': 'partial' if state is None or context is None else 'observed' if rows else 'empty',
            'collection_error': 'zigbee_sources_incomplete' if state is None or context is None else None,
            'coverage': ['zigbee_registry', 'cached_linkquality_measurement_time_unknown', 'retained_nodered_route', 'outages_retained_24h_only', 'area_not_reported', 'no_new_scan'],
            **page(rows, args, end)}


def handle(request, root=ROOT, now=None):
    now = time.time() if now is None else now
    if type(request) is not dict or set(request) != {'name', 'arguments'}:
        return {'state': 'refused', 'reason': 'invalid_parameters'}
    name, args = request['name'], request['arguments']
    allowed = {'host', 'offset', 'page_size', 'window_end', 'expected_digest', 'search'}
    if name == 'zigbee_devices_read':
        allowed |= {'view', 'device'}
    elif name != 'nodered_flow_errors_read':
        return {'state': 'refused', 'reason': 'invalid_parameters'}
    if type(args) is not dict or set(args) - allowed or args.get('host') != 'raspberry':
        return {'state': 'refused', 'reason': 'invalid_parameters'}
    size, offset = args.get('page_size', 20), args.get('offset', 0)
    end = stamp(args['window_end']) if 'window_end' in args else now
    digest = args.get('expected_digest')
    search, view, device = args.get('search', ''), args.get('view', 'devices'), args.get('device', '')
    if (type(size) is not int or not 1 <= size <= 50 or type(offset) is not int or not 0 <= offset <= 1000
        or end is None or not now - 900 <= end <= now
        or digest is not None and (type(digest) is not str or not re.fullmatch(r'[0-9a-f]{64}', digest))
        or offset and ('window_end' not in args or not digest)
        or type(search) is not str or re.fullmatch(r'[a-zA-Z0-9 _-]{0,48}', search) is None
        or view not in ('devices', 'logs') or type(device) is not str
        or device and not DEVICE_NAME.fullmatch(device) or view == 'logs' and not device):
        return {'state': 'refused', 'reason': 'invalid_parameters'}
    try:
        data = zigbee(root, args, end) if name == 'zigbee_devices_read' else flow_errors(root, args, end)
    except (OSError, ValueError, TypeError, AttributeError):
        data = {'state': 'partial', 'collection_error': 'diagnostic_source_invalid', 'items': []}
    return {'source': name, 'observed_at': utc(now), 'automatic_retry': False, **data}


if __name__ == '__main__':
    raw = sys.stdin.buffer.readline(4097)
    try:
        result = handle(json.loads(raw)) if len(raw) <= 4096 and raw.endswith(b'\n') else {'state': 'refused', 'reason': 'invalid_parameters'}
    except (ValueError, UnicodeError):
        result = {'state': 'refused', 'reason': 'invalid_parameters'}
    print(json.dumps(result, ensure_ascii=True, allow_nan=False, separators=(',', ':')))
