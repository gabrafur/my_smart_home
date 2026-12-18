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
NODE_ID = re.compile(r'[a-zA-Z0-9_.-]{1,128}\Z')
NOTIFICATION_DIGEST = re.compile(r'[a-f0-9]{64}\Z')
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
RECORDER_CONTEXT = 'nodered/context/recorder_retention_tab/flow.json'
PEOPLE_CONTEXT = 'nodered/context/ea0a6aa0d24ff863/flow.json'
HOST_REPORT = 'nodered/.host-health-observer/report.json'
HOST_ROLES = {'homeassistant', 'nodered', 'zigbee2mqtt', 'mosquitto', 'host_observation', 'events', 'procmon', 'docker'}
HOST_ACTIONS = {'start', 'die', 'restart', 'destroy', 'started', 'stopped', 'failed',
                'health_status: healthy', 'health_status: unhealthy', 'health_status: starting'}
HOST_METRICS = ('cpu_busy_percent', 'memory_available_bytes', 'memory_total_bytes', 'temperature_celsius',
                'disk_used_percent', 'inodes_used_percent', 'oom_kill_count')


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


def notification_flow_matches(nodes, tab_ids, notification_ids):
    if not notification_ids:
        return {}
    matches = {}
    for node in nodes:
        if type(node) is not dict:
            continue
        tab_id, node_id = node.get('z'), node.get('id')
        if type(tab_id) is not str or tab_id not in tab_ids or type(node_id) is not str or not NODE_ID.fullmatch(node_id):
            continue
        # Reproduce the global observer's exact notification identity. A match
        # restores only the already published tab ID, even when context omitted it.
        raw_id = f'nodered_observabilidade_global_node_error_{tab_id}_{node_id}'
        raw_id = re.sub(r'[^a-zA-Z0-9_-]+', '_', raw_id)[:255]
        digest = hashlib.sha256(raw_id.encode()).hexdigest()
        if digest in notification_ids:
            matches[digest] = tab_id if matches.get(digest, tab_id) == tab_id else None
    return matches


def flow_errors(root, args, end):
    nodes = safe_source(root, TABS, 8 * 1024 * 1024, list)
    if nodes is None:
        return {'state': 'unavailable', 'collection_error': 'flows_inventory_unavailable', 'items': []}
    tabs = {node['id']: node for node in nodes if type(node) is dict and node.get('type') == 'tab'
            and type(node.get('id')) is str and FLOW_ID.fullmatch(node['id']) and type(node.get('label')) is str}
    index = safe_source(root, INDEX, 65536)
    records = index.get('records') if index and index.get('schema_version') == 1 else None
    observed = stamp(index.get('observed_at')) if index else None
    valid = type(records) is list and observed is not None
    recent = []
    ids_to_match = set()
    for record in records[:32] if valid else []:
        if type(record) is not dict:
            continue
        timestamp = stamp(record.get('observed_at'))
        context, error = record.get('context'), record.get('error')
        if timestamp is None or not end - 86400 <= timestamp <= end or type(context) is not dict or type(error) is not dict:
            continue
        flow = context.get('flow')
        notification_id = record.get('notification_id')
        if flow is None and type(notification_id) is str and NOTIFICATION_DIGEST.fullmatch(notification_id):
            ids_to_match.add(notification_id)
        recent.append((flow, notification_id, timestamp, error))

    matches = notification_flow_matches(nodes, tabs, ids_to_match)
    history = {}
    for flow, notification_id, timestamp, error in recent:
        if flow is None and type(notification_id) is str:
            flow = matches.get(notification_id)
        reasons = error.get('reason_codes')
        if type(flow) is not str or flow not in tabs:
            continue
        if flow not in history or timestamp > history[flow][0]:
            codes = sorted({code for code in reasons if type(code) is str and code in ERROR_CODES}) if type(reasons) is list else []
            history[flow] = timestamp, codes or ['error_unclassified']
    search = args.get('search', '').casefold()
    rows = []
    for key, tab in tabs.items():
        if search not in (key + ' ' + tab['label']).casefold():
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
            'freshness_basis': 'last_error_index_write_not_heartbeat',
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
    routes = (context or {}).get('zigbee_route_incidents_v1') or {}
    if type(routes) is not dict or len(routes) > 256:
        routes = {}
    route_rows = {}
    for entry in routes.values():
        if type(entry) is not dict or not isinstance(entry.get('ieee'), str):
            continue
        failure = entry.get('last_failure_at')
        at = epoch_ms(failure, end) or stamp(failure)
        code = entry.get('last_error')
        if at is not None and at <= end and isinstance(code, str) and code in LOG_CODES:
            key = entry['ieee'].lower()
            if key not in route_rows or route_rows[key][0] < at:
                route_rows[key] = at, LOG_CODES[code]
    rows = []
    for address, label in sorted(names.items(), key=lambda item: item[1]):
        if name and label != name or args.get('search', '').casefold() not in label.casefold():
            continue
        original = database.get(address, {})
        via = paths.get(address, {})
        availability = incidents.get(label, {})
        last_seen = epoch_ms(original.get('lastSeen'), end)
        map_time = epoch_ms(via.get('observed_at'), end)
        cached = (state or {}).get(address, {})
        signal = cached.get('linkquality')
        battery = cached.get('battery')
        kind = original.get('type')
        power = original.get('powerSource')
        offline = availability.get('offline')
        reported = stamp(availability.get('last_seen_at')) or epoch_ms(availability.get('last_seen_at'), end)
        recorded_outages = outages.get(label)
        recent_outages = [record for record in recorded_outages if isinstance(record, dict)
                          and end - 86400 <= (stamp(record.get('start')) or 0) <= end] if type(recorded_outages) is list else None
        route_failure = route_rows.get(address.lower())
        outage_started = stamp(availability.get('outage_started_at'))
        rows.append({'device': label, 'type': kind if kind in ('Router', 'EndDevice') else None,
                     'power': power if power in ('Battery', 'Mains (single phase)', 'Mains (3 phase)', 'DC Source') else None,
                     'last_seen_at': utc(last_seen) if last_seen is not None else None,
                     'availability': ('offline' if offline else 'online') if type(offline) is bool and reported and reported <= end else 'unknown',
                     'availability_observed_at': utc(reported) if reported and reported <= end else None,
                     'linkquality': signal if type(signal) is int and 0 <= signal <= 255 else None,
                     'linkquality_measured_at': None,
                     'linkquality_time_reason': 'retained_state_has_no_measurement_timestamp',
                     'cached_battery_percent': battery if type(battery) in (int, float) and 0 <= battery <= 100 else None,
                     'cached_battery_measured_at': None,
                     'retained_outages_24h': len(recent_outages) if recent_outages is not None else None,
                     'current_outage_started_at': utc(outage_started) if offline is True and outage_started and outage_started <= end else None,
                     'outages_7d': None,
                     'area': None,
                     'route': [names[hop] for hop in via.get('path', []) if hop in names],
                     'map_observed_at': utc(map_time) if map_time is not None else None,
                     'map_age_seconds': round(end - map_time, 1) if map_time is not None else None,
                     'route_failure_observation': {'at': utc(route_failure[0]), 'code': route_failure[1]}
                                                 if route_failure else None,
                     'outage_cause': None,
                     'outage_cause_reason': 'retained_evidence_does_not_distinguish_power_battery_or_route'})
    return {'state': 'partial' if state is None or context is None else 'observed' if rows else 'empty',
            'collection_error': 'zigbee_sources_incomplete' if state is None or context is None else None,
            'coverage': ['zigbee_registry', 'cached_linkquality_measurement_time_unknown', 'retained_nodered_route', 'outages_retained_24h_only', 'area_not_reported', 'no_new_scan'],
            **page(rows, args, end)}


def host_report(root, end):
    path = root / HOST_REPORT
    parent = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        parent_stat = os.fstat(parent)
        if (parent_stat.st_uid, parent_stat.st_gid, stat.S_IMODE(parent_stat.st_mode)) != (0, 0, 0o755):
            raise ValueError('invalid_host_report_directory')
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        with os.fdopen(fd, 'rb') as report_file:
            entry = os.fstat(fd)
            if (not stat.S_ISREG(entry.st_mode) or (entry.st_uid, entry.st_gid) != (0, 0) or entry.st_nlink != 1
                    or stat.S_IMODE(entry.st_mode) != 0o644 or entry.st_size > 65536):
                raise ValueError('invalid_host_report_metadata')
            raw = report_file.read(65537)
            after = os.fstat(fd)
            if len(raw) > 65536 or (entry.st_size, entry.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                raise ValueError('host_report_changed')
            report = json.loads(raw)
    finally:
        os.close(parent)
    observed = stamp(report.get('observed_at'))
    if report.get('source') != 'fixed_readonly_host_observer' or observed is None or observed > end + 2:
        raise ValueError('invalid_host_report')
    timing = report.get('timing_v1', {})
    resources = report.get('resources', {})
    sampled = stamp(resources.get('observed_at'))
    values = resources.get('data', {})
    supplemental = report.get('additional_read_evidence_v1', {})
    return {'state': 'observed' if end - observed <= 60 else 'partial', 'producer_observed_at': utc(observed),
            'clock_stable': timing.get('clock_stable') if type(timing.get('clock_stable')) is bool else None,
            'clock_change_count': count(timing.get('clock_change_count')),
            'evicted_event_records': count(report.get('evicted_event_records')),
            'streams': {key: status.get('state') if status.get('state') in ('connected', 'unknown') else 'unknown'
                        for key, status in report.get('sources', {}).items() if key in ('docker', 'systemd') and type(status) is dict},
            'samples': [{'at': utc(sampled), 'metrics': {key: value for key, value in values.items() if key in HOST_METRICS
                         and type(value) in (int, float) and 0 <= value <= 10**18}}]
                       if sampled is not None and sampled <= observed + 1 else [],
            'items': [event for row in report.get('events', [])[:64] if (event := host_event(row, observed)) is not None],
            'recorder': recorder_metadata(supplemental.get('recorder'), observed),
            'backup_lineage': backup_metadata(supplemental.get('backup_lineage'), observed),
            'scheduled_jobs': schedule_metadata(supplemental.get('scheduled_jobs'), observed),
            'swap_samples': [{'at': row['at'], 'used_bytes': count(row.get('used_bytes'))}
                             for row in supplemental.get('swap_samples', [])[:48]
                             if type(row) is dict and past_stamp(row.get('at'), observed)],
            'coverage': ['bounded_volatile_event_ring', 'latest_resource_sample_only', 'no_initial_inventory']}


def past_stamp(value, observed):
    parsed = stamp(value)
    return utc(parsed) if parsed is not None and 0 < parsed <= observed + 1 else None


def recorder_metadata(source, observed):
    if type(source) is not dict:
        return {'state': 'unknown', 'collection_error': 'recorder_observation_missing', 'items': []}
    state = source.get('state')
    error = source.get('collection_error')
    return {'state': state if state in ('unknown', 'partial', 'observed') else 'unknown',
            'observed_at': past_stamp(source.get('observed_at'), observed),
            'window_start': past_stamp(source.get('window_start'), observed),
            'window_end': past_stamp(source.get('window_end'), observed),
            'oldest_host_load_record_at': past_stamp(source.get('oldest_host_load_record_at'), observed),
            'items': [value for row in source.get('items', [])[:32] if (value := past_stamp(row, observed))],
            'collection_error': None if error is None else 'indexed_recorder_read_unavailable'}


def backup_metadata(source, observed):
    if type(source) is not dict:
        return {'state': 'unknown', 'collection_error': 'backup_observation_missing'}
    state = source.get('state')
    comparable = state in ('same_bundle', 'different_bundle')
    return {'state': state if comparable else 'unknown',
            'collection_error': None if comparable else 'comparable_verified_receipts_unavailable',
            **{key: past_stamp(source.get(key), observed) for key in
               ('capture_at', 'remote_created_at', 'remote_verified_at', 'restored_capture_at', 'restore_finished_at')},
            'exact_remote_download_restoration_proven': False}


SCHEDULES = ('raspberry-mcp-collect.timer', 'raspberry-nodered-admin-drift.timer',
             'raspberry-nodered-admin-repin.timer', 'raspberry-router-collect.timer')


def schedule_metadata(value, observed):
    if type(value) is not dict:
        return {'state': 'unknown', 'collection_error': 'schedule_evidence_missing', 'items': []}
    result = []
    for row in value.get('items', [])[:len(SCHEDULES)]:
        if type(row) is dict and row.get('timer') in SCHEDULES:
            following = stamp(row.get('next_trigger_at'))
            result.append({'timer': row['timer'],
                           'last_trigger_at': past_stamp(row.get('last_trigger_at'), observed),
                           'next_trigger_at': utc(following) if following is not None else None})
    return {'state': 'observed' if len(result) == len(SCHEDULES) else 'partial' if result else 'unknown',
            'collection_error': None if result else 'fixed_timer_inventory_unavailable', 'items': result,
            'coverage': ['fixed_systemd_timers_only', 'last_trigger_is_not_success']}


def count(value):
    return value if type(value) is int and 0 <= value <= 10**12 else None


def host_event(row, observed):
    if type(row) is not dict or row.get('source') not in ('docker', 'systemd') or row.get('service') not in HOST_ROLES:
        return None
    occurred = stamp(row.get('occurred_at'))
    collected = stamp(row.get('observed_at'))
    if occurred is None or collected is None or collected > observed + 1 or row.get('action') not in HOST_ACTIONS:
        return None
    return {'at': utc(occurred), 'collected_at': utc(collected), 'source': row['source'], 'role': row['service'],
            'action': row['action'], 'clock_ordered': row.get('source_clock_ordered') is True and occurred <= collected}


# Zigbee network view (03/12/2026): the bridge, coordinator and network as Eva sees Home Assistant and Node-RED.
# Every fact comes from a producer that already exists: the Node-RED Zigbee monitor (network phase, hourly path
# scan and its policy), the Zigbee2MQTT log (start, coordinator firmware, adapter errors) and the coordinator
# backup that zigbee-herdsman writes after reading the adapter. The backup file holds the network key, so only its
# modification time is read. No command is sent to Zigbee2MQTT and no device address leaves the broker.
COORDINATOR_FIRMWARE = re.compile(r"Coordinator firmware version: '(\{.{0,300}\})'")
ADAPTER_ERROR = re.compile(r'\] error:\s+(?:zh:(?:adapter|zstack|ember|deconz|zigate|zboss)\S*:|z2m: (?:Adapter disconnected'
                           r'|Failed to start zigbee|Error while starting))', re.I)
SCAN_FAILURE = re.compile(r'\] error:\s+z2m: Failed to execute (?:routing table|LQI) for ')
PHASES = ('online', 'offline', 'degraded', 'recovering', 'starting', 'maintenance')


def local_seconds(match, zone):
    try:
        return dt.datetime.fromisoformat(match[1] + 'T' + match[2]).replace(tzinfo=zone).timestamp()
    except ValueError:
        return None


def head_read(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError('fixed_source_not_regular')
        return os.pread(fd, limit, 0).decode('utf8', 'replace')
    finally:
        os.close(fd)


def zigbee_log_facts(root, end, zone):
    folders = sorted((path for path in (root / 'zigbee2mqtt/log').iterdir()
                      if re.fullmatch(r'\d{4}-\d\d-\d\d\.\d\d-\d\d-\d\d', path.name) and not path.is_symlink()),
                     reverse=True)[:3]
    if not folders:
        raise ValueError('zigbee_logs_missing')
    head = head_read(folders[0] / 'log.log', 16384)
    start_line = next((LOG_START.match(line) for line in head.splitlines() if 'zigbee-herdsman started' in line), None)
    started = local_seconds(start_line, zone) if start_line else None
    firmware = None
    found = COORDINATOR_FIRMWARE.search(head)
    if found:
        try:
            meta = json.loads(found[1])
            firmware = {'type': meta.get('type') if isinstance(meta.get('type'), str) and re.fullmatch(r'[A-Za-z0-9_.-]{1,32}', meta['type']) else None,
                        'revision': meta.get('meta', {}).get('revision') if type(meta.get('meta', {}).get('revision')) is int else None}
        except (ValueError, AttributeError):
            firmware = None
    counts = {'errors': 0, 'warnings': 0, 'adapter_errors': 0, 'network_map_device_failures': 0}
    oldest, clipped_any = None, False
    for folder in folders:
        try:
            raw, clipped = fixed_read(folder / 'log.log', 2097152, tail=True)
        except (OSError, ValueError):
            clipped_any = True
            continue
        clipped_any |= clipped
        for line in raw.splitlines():
            match = LOG_START.match(line)
            at = local_seconds(match, zone) if match else None
            if at is None or not end - 86400 <= at <= end:
                continue
            oldest = at if oldest is None else min(oldest, at)
            level = line[line.index(']') + 2:].split(':', 1)[0].lower() if ']' in line else ''
            counts['errors'] += level == 'error'
            counts['warnings'] += level in ('warning', 'warn')
            counts['adapter_errors'] += bool(ADAPTER_ERROR.search(line))
            counts['network_map_device_failures'] += bool(SCAN_FAILURE.search(line))
    complete = not clipped_any or (oldest is not None and oldest <= end - 86000)
    return {'last_start_at': utc(started) if started and started <= end else None,
            'coordinator_firmware': firmware, 'log_24h': {**counts, 'complete': complete,
            'window_start': utc(end - 86400) if complete else utc(oldest) if oldest else None}}


def zigbee_network(root, end):
    context = safe_source(root, ZIGBEE_CONTEXT, 1048576)
    monitor = (context or {}).get('zigbee_network_monitor_state_v1')
    scan = (context or {}).get('zigbee_path_scan')
    policy = (context or {}).get('zigbee_path_policy_v1')
    routes = (context or {}).get('zigbee_route_incidents_v1')
    network = None
    if type(monitor) is dict:
        checked = stamp(monitor.get('last_checked_at'))
        network = {'phase': monitor.get('phase') if monitor.get('phase') in PHASES else 'unknown',
                   'raw_state': monitor.get('raw_state') if monitor.get('raw_state') in PHASES else 'unknown',
                   'incident_open': monitor.get('incident_open') if type(monitor.get('incident_open')) is bool else None,
                   'last_checked_at': utc(checked) if checked and checked <= end else None,
                   'last_outage_at': utc(stamp(monitor.get('last_outage_at'))) if stamp(monitor.get('last_outage_at')) else None,
                   'last_recovery_at': utc(stamp(monitor.get('last_recovery_at'))) if stamp(monitor.get('last_recovery_at')) else None,
                   'last_outage_duration_s': monitor.get('last_outage_duration_s')
                   if type(monitor.get('last_outage_duration_s')) in (int, float) else None,
                   'rule_owner': 'nodered_monitoramento_zigbee'}
    path_scan = None
    if type(scan) is dict:
        at = epoch_ms(scan.get('at'), end)
        interval = policy.get('scan_interval_min') if type(policy) is dict and type(policy.get('scan_interval_min')) is int else None
        path_scan = {'status': scan.get('status') if scan.get('status') in ('ok', 'error', 'timeout', 'failed') else 'unknown',
                     'pending': scan.get('pending') if type(scan.get('pending')) is bool else None,
                     'at': utc(at) if at else None, 'age_seconds': round(end - at) if at else None,
                     'producer_interval_seconds': interval * 60 if interval and 0 < interval <= 1440 else None}
    open_routes = sum(1 for entry in routes.values() if type(entry) is dict and entry.get('incident_open') is True) \
        if type(routes) is dict and len(routes) <= 256 else None
    try:
        backup = os.stat(root / 'zigbee2mqtt/coordinator_backup.json', follow_symlinks=False)
        backup_at = backup.st_mtime if stat.S_ISREG(backup.st_mode) and backup.st_mtime <= end + 2 else None
    except OSError:
        backup_at = None
    try:
        logs = zigbee_log_facts(root, end, ZoneInfo(os.environ.get('ZIGBEE_LOG_TZ', 'UTC')))
        log_error = None
    except (OSError, ValueError, ZoneInfoNotFoundError, UnicodeError):
        logs, log_error = {'last_start_at': None, 'coordinator_firmware': None, 'log_24h': None}, 'zigbee_logs_unavailable'
    missing = [name for name, value in (('nodered_network_monitor', network), ('nodered_path_scan', path_scan),
                                         ('coordinator_backup', backup_at), ('zigbee2mqtt_log', logs['log_24h'])) if value is None]
    return {'state': 'partial' if missing else 'observed', 'collection_error': log_error, 'sources_missing': missing,
            'network_monitor': network, 'path_scan': path_scan, 'open_route_incidents': open_routes,
            'coordinator': {'firmware': logs['coordinator_firmware'],
                            'last_backup_at': utc(backup_at) if backup_at else None,
                            'last_backup_age_seconds': round(end - backup_at) if backup_at else None,
                            'adapter_errors_24h': (logs['log_24h'] or {}).get('adapter_errors')},
            'zigbee2mqtt': {'last_start_at': logs['last_start_at'], 'log_24h': logs['log_24h']},
            'coverage': ['nodered_monitor_and_path_scan_retained', 'zigbee2mqtt_log_last_24h_counts_only',
                         'coordinator_backup_mtime_only', 'no_device_addresses', 'no_new_scan']}


# Exterior lighting (Node-RED tab iluminacao_externa): the last operation the flow persisted, its targets in the
# deployed flow and what Zigbee2MQTT logged for each target around it. Nothing here commands or re-reads a device.
EXTERIOR_TAB = 'ce258dec9814b96b'
EXTERIOR_CONTEXT = 'nodered/context/' + EXTERIOR_TAB + '/flow.json'
EXTERIOR_TARGETS_NODE = 'ext_check_states'
RUN_BEFORE, RUN_AFTER, RUN_CONFIRM = 7 * 86400, 600, 60
LOG_LINE = re.compile(r"^\[(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\]\s+(?:error|warning|warn|info):\s+z2m(?::mqtt)?:\s+(.*)$")
STATE_PUBLISH = re.compile(r"MQTT publish: topic 'zigbee2mqtt/([a-zA-Z0-9_-]{1,64})', payload '(\{.*\})'$")
AVAILABILITY_PUBLISH = re.compile(r"MQTT publish: topic 'zigbee2mqtt/([a-zA-Z0-9_-]{1,64})/availability', payload '\{\"state\":\"(online|offline)\"\}'$")
SET_FAILED = re.compile(r"Publish 'set' 'state' to '([a-zA-Z0-9_-]{1,64})' failed")
SET_DIRECTION = re.compile(r'\bgenOnOff\.(on|off)\(')


def exterior_targets(flows):
    node = next((n for n in flows if type(n) is dict and n.get('id') == EXTERIOR_TARGETS_NODE and n.get('z') == EXTERIOR_TAB), None)
    if node is None:
        return None
    found = re.findall(r'switch\.([a-z0-9_]{1,64})', json.dumps(node.get('outputProperties')))
    return sorted(set(found)) or None


def target_events(root, names, start, end, zone):
    """State publishes, availability and failed commands logged by Zigbee2MQTT for the named devices."""
    events, partial = [], False
    for directory in sorted((root / 'zigbee2mqtt/log').iterdir(), reverse=True)[:6]:
        if not re.fullmatch(r'\d{4}-\d\d-\d\d\.\d\d-\d\d-\d\d', directory.name) or directory.is_symlink():
            continue
        try:
            raw, clipped = fixed_read(directory / 'log.log', 4 * 1048576, tail=True)
        except (OSError, ValueError):
            partial = True
            continue
        partial |= clipped
        for line in raw.splitlines():
            match = LOG_LINE.match(line)
            if not match:
                continue
            at = local_seconds(match, zone)
            if at is None or not start <= at <= end:
                continue
            body = match[3]
            published = STATE_PUBLISH.search(body)
            if published and published[1] in names:
                try:
                    payload = json.loads(published[2])
                except ValueError:
                    continue
                state = payload.get('state') if type(payload) is dict else None
                if state in ('ON', 'OFF'):
                    events.append({'at': at, 'device': published[1], 'kind': 'state_reported', 'value': state.lower()})
                continue
            available = AVAILABILITY_PUBLISH.search(body)
            if available and available[1] in names:
                events.append({'at': at, 'device': available[1], 'kind': 'availability', 'value': available[2]})
                continue
            failed = SET_FAILED.search(body)
            if failed and failed[1] in names:
                code = next((c for m, c in LOG_CODES.items() if m in body), 'command_failed_unclassified')
                direction = SET_DIRECTION.search(body)
                events.append({'at': at, 'device': failed[1], 'kind': 'command_failed', 'value': code,
                               'requested_state': direction[1] if direction else None})
    events.sort(key=lambda e: e['at'])
    return events, partial


def judge_target(device, expected, issued, events):
    mine = [e for e in events if e['device'] == device]
    # The log has one-second resolution. A report in the issue second has unknown ordering.
    before = [e for e in mine if e['kind'] == 'state_reported' and e['at'] < int(issued)]
    previous = before[-1]['value'] if before else None
    window = [e for e in mine if int(issued) <= e['at'] <= issued + RUN_CONFIRM]
    failed = next((e for e in window if e['kind'] == 'command_failed' and e['at'] > issued
                   and e['requested_state'] == expected), None)
    reported = [e for e in window if e['kind'] == 'state_reported']
    latest = reported[-1] if reported else None
    later = [e for e in mine if e['kind'] == 'state_reported' and issued + RUN_CONFIRM < e['at'] <= issued + RUN_AFTER]
    row = {'device': device, 'entity_id': 'switch.' + device, 'expected': expected, 'previous_reported': previous,
           'previous_reported_at': utc(before[-1]['at']) if before else None,
           'previous_basis': 'zigbee2mqtt_last_logged_state_may_be_cache_republish' if before else None,
           'reported_after_command': latest['value'] if latest else None,
           'reported_at': utc(latest['at']) if latest else None,
           'command_failure': failed['value'] if failed else None,
           'command_failure_at': utc(failed['at']) if failed else None,
           'state_after_window': later[-1]['value'] if later else None}
    if failed and (latest is None or latest['value'] != expected):
        verdict, reason = 'failed', 'command_failed_at_radio'
    elif latest and latest['value'] != expected and latest['at'] > issued:
        verdict, reason = 'failed', 'reported_opposite_state'
    elif latest and latest['value'] != expected:
        verdict, reason = 'insufficient_evidence', 'opposite_report_order_unknown'
    elif latest and (previous not in (None, expected) or any(e['value'] != expected for e in reported)):
        verdict, reason = 'changed_state', 'device_reported_change_to_expected_within_window'
    elif latest and previous == expected:
        verdict, reason = 'already_expected', 'already_in_expected_state_before_command'
    elif latest:
        verdict, reason = 'insufficient_evidence', 'previous_state_not_in_retained_logs'
    else:
        verdict, reason = 'insufficient_evidence', 'no_zigbee2mqtt_record_for_target_in_window'
    # A nearby transition (even one observed by the flow) carries no matching command receipt.
    row.update(verdict=verdict, verdict_reason=reason,
               state_change_attribution='unproven' if verdict == 'changed_state' else None)
    return row


FLOW_OUTCOMES = ('active_confirmed', 'target_failure', 'target_mismatch', 'all_confirmed', 'partial_evidence')
FLOW_CLOSE_REASONS = ('all_targets_concluded', 'deadline', 'runtime_restarted')
FLOW_TARGET_VERDICTS = ('confirmed', 'failed', 'mismatch', 'no_report')
FLOW_NOTICES = ('out_of_service', 'none', 'failure_notice', 'duplicate_of_open_incident', 'dismissed_after_targets_confirmed')


def flow_target_result(result, operation_id):
    """Per-target result the flow closed for this operation (since 05/12/2026), projected on closed vocabularies."""
    if type(result) is not dict or result.get('operation_id') != operation_id or result.get('outcome') not in FLOW_OUTCOMES \
            or result.get('close_reason') not in FLOW_CLOSE_REASONS or type(result.get('targets')) is not list:
        return None
    rows = []
    for row in result['targets'][:8]:
        if type(row) is not dict or not re.fullmatch(r'[a-z0-9_]{1,64}', str(row.get('id'))) or row.get('verdict') not in FLOW_TARGET_VERDICTS:
            return None
        code = row.get('failure_code')
        rows.append({'device': row['id'], 'verdict': row['verdict'],
                     'reason': row.get('reason') if re.fullmatch(r'[a-z_]{1,64}', str(row.get('reason'))) else None,
                     'failure_code': code if type(code) is str and re.fullmatch(r'[a-z_]{1,48}', code) else None})
    closed = result.get('closed_at')
    return {'outcome': result['outcome'], 'close_reason': result['close_reason'],
            'closed_at': utc(closed / 1000) if type(closed) in (int, float) and closed > 0 else None,
            'notice': result.get('notice') if result.get('notice') in FLOW_NOTICES else None,
            'command_repeated': result.get('command_repeated') is True, 'targets': rows}


def lighting_service(book, targets, end):
    """Project only the flow's journal. Never infer transitions from HA notification removals."""
    def identifier(value):
        return value if type(value) is str and re.fullmatch(r'[A-Za-z0-9_-]{1,200}', value) else None

    def timestamp(value):
        at = epoch_ms(value, end)
        return utc(at) if at else None

    def source(row):
        value = row.get('source')
        return value if value in ('deadline', 'bridge_logging', 'device_announce', 'zigbee_last_seen',
                                  'zigbee_reported_expected_state_after_command', 'home_assistant_fresh_report_matches') else None

    devices, events = {}, []
    if type(book) is dict and book.get('version') == 1 and type(book.get('devices')) is dict:
        for target in targets or []:
            row = book['devices'].get(target)
            if type(row) is not dict or row.get('state') not in ('active', 'failing', 'out_of_service'):
                continue
            if type(row.get('count')) is not int or not 0 <= row['count'] <= 4 or row.get('limit') not in (None, 3, 4):
                continue
            devices[target] = dict(state=row['state'], count=row['count'], limit=row.get('limit'), source=source(row),
                                   episode_id=identifier(row.get('episode_id')), last_execution=identifier(row.get('last_execution')),
                                   failure_code=row.get('failure_code') if row.get('failure_code') in
                                   ('nwk_no_route', 'mac_no_ack', 'mac_channel_access_failure', 'delivery_failed', 'timeout', 'no_response') else None,
                                   **{k: timestamp(row.get(k)) for k in ('first_failure_at', 'last_failure_at', 'entered_at',
                                                                         'returned_at', 'confirmed_at', 'last_issued_at')})
        for event in book['events'][-32:] if type(book.get('events')) is list else []:
            if type(event) is not dict or type(event.get('id')) is not str or event['id'] not in devices:
                continue
            if event.get('state') not in ('active', 'out_of_service') or not identifier(event.get('episode_id')) or not source(event):
                continue
            if timestamp(event.get('at')) and timestamp(event.get('recorded_at')):
                notice = 'nodered_observabilidade_global_external_lighting_target_failure_exterior_light_' + event['id']
                events.append(dict(device=event['id'], state=event['state'], episode_id=event['episode_id'], source=source(event),
                                   notification_object_id=hashlib.sha256(notice.encode()).hexdigest(),
                                   at=timestamp(event['at']), recorded_at=timestamp(event['recorded_at'])))
    return dict(source='external_service_v1', by_target=devices, events=events, delivery='not_verified')


def automation_runs(root, end, zone):
    flows = safe_source(root, TABS, 8 * 1024 * 1024, list)
    context = safe_source(root, EXTERIOR_CONTEXT, 262144)
    if flows is None or context is None:
        return {'state': 'unknown', 'collection_error': 'automation_sources_unavailable', 'runs': []}
    targets = exterior_targets(flows)
    confirmation_source = 'external_confirmation_incident_v1'
    result_source = 'external_operation_result_v1'
    confirmation = context.get(confirmation_source)
    result = context.get(result_source)
    # The pending expectation is closed as soon as the flow concludes; the durable last-operation record
    # (written with the command since 05/12/2026) and the per-lamp result the flow closed survive it. The newest is the last run.
    candidates = [v for v in (context.get('external_last_operation_v1'), context.get('external_pending_v1'), result)
                  if type(v) is dict and v.get('expected') in ('on', 'off') and type(v.get('issued_at')) in (int, float)]
    pending = max(candidates, key=lambda v: v['issued_at']) if candidates else None
    base = {'target_service': lighting_service(context.get('external_service_v1'), targets, end),
            'automation': 'iluminacao_externa', 'targets': targets,
            'targets_source': 'deployed_flow_confirmation_node', 'retention': 'last_persisted_operation_only',
            'coverage': ['nodered_persistent_context', 'deployed_flows_file', 'zigbee2mqtt_rotated_logs',
                         'zigbee2mqtt_does_not_log_received_set_at_info', 'no_device_command_or_readback']}
    if not targets:
        return dict(base, state='unknown', collection_error='automation_targets_unavailable', runs=[])
    if pending is None:
        return dict(base, state='empty', collection_error=None, runs=[], reason='no_persisted_operation')
    issued = pending['issued_at'] / 1000
    if not 0 < issued <= end:
        return dict(base, state='unknown', collection_error='operation_time_invalid', runs=[])
    events, partial = target_events(root, set(targets), issued - RUN_BEFORE, min(end, issued + RUN_AFTER), zone)
    rows = [judge_target(device, pending['expected'], issued, events) for device in targets]
    closed = flow_target_result(result, pending.get('operation_id'))
    if closed and type(result.get('summary')) is dict:
        summary = result['summary']
        closed['summary'] = {k: [t for t in targets if t in summary[k]] for k in
                             ('active', 'confirmed', 'new_failures', 'out_of_service') if type(summary.get(k)) is list}
    flow_view, confirmation_snapshot = None, None
    if type(confirmation) is dict and confirmation.get('operation_id') == pending.get('operation_id'):
        flow_view = {'failed': confirmation.get('failed') if type(confirmation.get('failed')) is bool else None,
                     'incident_open': confirmation.get('incident_open') if type(confirmation.get('incident_open')) is bool else None,
                     'awaiting_fresh_report': confirmation.get('awaiting_fresh_report') if type(confirmation.get('awaiting_fresh_report')) is bool else None}
        observed = epoch_ms(confirmation.get('observed_at'), end)
        if observed is not None and observed < issued:
            observed = None
        confirmation_snapshot = {
            'source': confirmation_source, 'scope': 'home_assistant_confirmation',
            'role': 'historical' if closed is not None else 'outcome_fallback',
            'observed_at': utc(observed) if observed is not None else None,
            'age_seconds': round(end - observed) if observed is not None else None,
            **flow_view,
        }
    verdicts = [r['verdict'] for r in rows]
    outcome_source = confirmation_source if flow_view is not None else None
    if closed is not None:
        flow_outcome = 'closed_' + closed['outcome']
        outcome_source = result_source
    elif flow_view is None:
        flow_outcome = 'not_recorded_for_this_operation'
    elif flow_view['failed'] is True:
        flow_outcome = 'failed'
    elif flow_view['awaiting_fresh_report'] is True:
        flow_outcome = 'inconclusive_awaiting_fresh_report'
    elif flow_view['failed'] is False:
        flow_outcome = 'succeeded'
    else:
        flow_outcome = 'unknown'
    # Only a concluded success can disagree with device evidence of failure in the confirmation window.
    disagreement = flow_outcome in ('succeeded', 'closed_all_confirmed') and 'failed' in verdicts
    trigger = pending.get('trigger')
    if trigger not in ('manual', 'sunset', 'sunrise', 'unrecorded'):
        trigger, trigger_reason = None, 'not_recorded_by_flow'
    else:
        trigger_reason = 'recorded_by_flow' if trigger != 'unrecorded' else 'flow_source_outside_known_triggers'
        trigger = None if trigger == 'unrecorded' else trigger
    run = {'operation_id': pending.get('operation_id') if type(pending.get('operation_id')) is str and re.fullmatch(r'[A-Za-z0-9_-]{1,64}', pending['operation_id']) else None,
           'issued_at': utc(issued), 'expected': pending['expected'],
           'trigger': trigger, 'trigger_reason': trigger_reason,
           'command_evidence': 'zigbee2mqtt_set_receipt_not_logged',
           'observation_complete': end >= issued + RUN_AFTER, 'targets': rows,
           'flow_confirmation': flow_view if closed is None else None,
           'flow_confirmation_snapshot': confirmation_snapshot,
           'flow_outcome': flow_outcome, 'flow_outcome_source': outcome_source, 'flow_target_result': closed,
           'flow_confirmation_disagrees_with_device_evidence': disagreement}
    recent, clipped = target_events(root, set(targets), end - 86400, end, zone)
    last, unattributed = {}, []
    for event in recent:
        if event['kind'] != 'state_reported':
            continue
        changed = event['device'] in last and last[event['device']] != event['value']
        last[event['device']] = event['value']
        if changed and not int(issued) <= event['at'] <= issued + RUN_CONFIRM:
            unattributed.append({'at': utc(event['at']), 'device': event['device'], 'value': event['value']})
    partial = partial or clipped
    return dict(base, state='partial' if partial else 'observed', collection_error='zigbee_logs_clipped' if partial else None,
                runs=[run], unattributed_state_changes_24h=unattributed[-50:],
                unattributed_basis='state_change_outside_retained_operation_confirmation_window')


MQTT_PROBE = Path('/run/raspberry-mqtt-probe/result.json')
MQTT_STATES = ('ok', 'failed', 'isolation_not_proven')
MQTT_STEPS = ('connect', 'subscribe', 'publish', 'isolation')
MQTT_ISOLATION = ('device_topic_refused', 'device_topic_withheld', 'device_topic_delivered', 'unknown')


def mqtt_probe(path, end, owner=0):
    """Isolated MQTT probe (own user confined by the broker ACL). Freshness is the producer's own valid_until."""
    try:
        info = os.stat(path, follow_symlinks=False)
        if info.st_uid != owner or info.st_mode & 0o022:
            raise ValueError('mqtt_probe_result_not_root_owned')
        data = json_file(path, 4096)
    except FileNotFoundError:
        return {'state': 'unknown', 'collection_error': 'mqtt_probe_result_missing'}
    if type(data) is not dict or data.get('source') != 'mqtt_functional_probe':
        return {'state': 'unknown', 'collection_error': 'mqtt_probe_result_invalid'}
    observed, until = data.get('observed_at'), data.get('valid_until')
    if type(observed) not in (int, float) or type(until) not in (int, float) or not 0 < observed <= end + 2 or until <= observed:
        return {'state': 'unknown', 'collection_error': 'mqtt_probe_time_invalid'}
    fresh = end <= until
    result = data.get('state') if data.get('state') in MQTT_STATES else 'unknown'
    return {'state': 'observed' if fresh else 'stale', 'collection_error': None,
            'probe_result': result, 'fresh': fresh, 'observed_at': utc(observed), 'valid_until': utc(until),
            'age_seconds': round(max(0, end - observed), 1),
            'failed_step': data.get('failed_step') if data.get('failed_step') in MQTT_STEPS else None,
            'reason': data.get('reason') if type(data.get('reason')) is str and re.fullmatch(r'[a-z0-9_]{1,48}', data['reason']) else None,
            'round_trip_ms': data.get('round_trip_ms') if type(data.get('round_trip_ms')) in (int, float) else None,
            'isolation': data.get('isolation') if data.get('isolation') in MQTT_ISOLATION else 'unknown',
            'cadence_seconds': data.get('cadence_seconds') if type(data.get('cadence_seconds')) is int else None,
            'coverage': ['own_user_confined_to_raspberry_mcp_probe_topics', 'publish_subscribe_round_trip_qos1',
                         'retained_device_topic_must_be_withheld', 'no_device_topic_published_or_read']}


# Critical flows (alarm, garage gate, Zigbee monitor): the last decision each flow persisted in its own context. Only
# closed fields leave the file; the infrastructure route correlates them with a narrow Recorder window.
CRITICAL_CONTEXTS = {
    'alarm': ('nodered/context/alarm_house_tab/flow.json', 'alarm_house_state_v1'),
    'garage_gate': ('nodered/context/29d64664bf8cbde8/flow.json', 'garage_gate_state_v1'),
    'zigbee_monitor': ('nodered/context/monitoramento_zigbee_tab/flow.json', 'zigbee_network_monitor_state_v1'),
    'vehicle_remote_command': ('nodered/context/c22d8b12055e87f7/flow.json', 'vehicle_primary_remote_attempts_v1'),
}
VEHICLE_COMMANDS = ('lock', 'unlock', 'climate_on', 'climate_off', 'hazard_lights_and_horn')


def vehicle_attempts(row):
    """One record per remote-command attempt: identity, times and sources, result and notice state; no reason text."""
    token = lambda v, n: v if type(v) is str and re.fullmatch(r'[A-Za-z0-9_:.+-]{1,%d}' % n, v) else None
    enum = lambda v, allowed: v if v in allowed else None
    when = lambda v: utc(epoch(v)) if epoch(v) else None
    attempts = row.get('attempts') if type(row.get('attempts')) is dict else {}
    out = []
    for item in sorted((a for a in attempts.values() if type(a) is dict),
                       key=lambda a: a.get('opened_ms') if type(a.get('opened_ms')) in (int, float) else 0, reverse=True)[:10]:
        attempt_id = token(item.get('attempt_id'), 64)
        if attempt_id is None:
            continue
        sources = item.get('sources') if type(item.get('sources')) is dict else {}
        nr, ha = sources.get('nodered'), sources.get('home_assistant')
        notice = item.get('notice') if type(item.get('notice')) is dict else {}
        out.append({
            'attempt_id': attempt_id,
            'origin': enum(item.get('origin'), ('nodered', 'home_assistant')),
            'command': enum(item.get('command'), VEHICLE_COMMANDS),
            'opened_at': when(item.get('opened_ms')),
            'binding': enum(item.get('binding'), ('attempt_id', 'attempt_lease', 'ha_only')),
            'command_result': enum(item.get('result'), ('pending', 'failed', 'accepted', 'conflict')),
            'nodered_receipt': {'result': enum(nr.get('result'), ('failed', 'accepted')), 'stage': token(nr.get('stage'), 40),
                                'at': token(nr.get('at'), 64)} if type(nr) is dict else None,
            'nodered_receipt_at': when(item.get('receipt_ms')),
            'home_assistant_result': {'state': enum(ha.get('state'), ('requesting', 'failed', 'accepted')),
                                      'stage': token(ha.get('stage'), 40), 'at': token(ha.get('at'), 64),
                                      'started_at': token(ha.get('started_at'), 64)} if type(ha) is dict else None,
            'notice_state': enum(notice.get('state'), ('none', 'sent_to_hub', 'dry_run')),
            'notice_at': token(notice.get('at'), 64),
            'notice_trigger_source': enum(notice.get('trigger_source'), ('nodered', 'home_assistant')),
        })
    return out


def epoch(value):
    if type(value) in (int, float) and value > 0:
        return value / 1000 if value > 1e11 else float(value)
    return stamp(value) if type(value) is str else None


def critical_flow_records(root, end):
    records = {}
    for name, (relative, key) in CRITICAL_CONTEXTS.items():
        context = safe_source(root, relative, 1048576)
        row = context.get(key) if context else None
        if type(row) is not dict:
            records[name] = {'state': 'unknown', 'collection_error': 'flow_record_missing' if context else 'flow_context_unreadable'}
            continue
        if name == 'alarm':
            desired = row.get('desired') if row.get('desired') in ('arm', 'disarm') else None
            at = epoch(row.get('updated_at'))
            source = row.get('source') if type(row.get('source')) is str and re.fullmatch(r'[a-z_]{1,48}', row['source']) else None
            records[name] = {'state': 'observed' if desired and at else 'unknown', 'desired': desired, 'decided_at': utc(at) if at else None,
                             'decided_ts': at, 'source': source}
        elif name == 'garage_gate':
            pulse, relay_at = epoch(row.get('last_pulse_ms')), epoch(row.get('relay_state_at'))
            relay = row.get('relay_state') if row.get('relay_state') in ('ON', 'OFF') else None
            records[name] = {'state': 'observed' if pulse else 'unknown', 'last_pulse_at': utc(pulse) if pulse else None,
                             'pulse_ts': pulse, 'relay_reported_state': relay,
                             'relay_reported_at': utc(relay_at) if relay_at else None}
        elif name == 'vehicle_remote_command':
            attempts = vehicle_attempts(row)
            records[name] = {'state': 'observed' if attempts else 'empty', 'attempts': attempts,
                             'last_attempt_id': next((a['attempt_id'] for a in attempts if a['attempt_id'] == row.get('last_attempt_id')), None)}
        else:
            phase = row.get('phase') if row.get('phase') in ('online', 'offline', 'degraded', 'unknown', 'recovering') else 'unknown'
            outage, recovery = epoch(row.get('last_outage_at')), epoch(row.get('last_recovery_at'))
            notified = epoch(row.get('last_notification_at'))
            records[name] = {'state': 'observed' if outage or phase != 'unknown' else 'unknown', 'phase': phase,
                             'incident_open': row.get('incident_open') is True,
                             'last_outage_at': utc(outage) if outage else None, 'outage_ts': outage,
                             'last_recovery_at': utc(recovery) if recovery else None, 'recovery_ts': recovery,
                             'last_outage_duration_s': row.get('last_outage_duration_s') if type(row.get('last_outage_duration_s')) in (int, float) else None,
                             'last_notification_at': utc(notified) if notified else None,
                             'last_checked_at': utc(epoch(row.get('last_checked_at'))) if epoch(row.get('last_checked_at')) else None}
    return {'state': 'observed', 'flows': records,
            'coverage': ['persisted_flow_decisions_only', 'no_device_identifiers', 'no_notification_text']}


# Restore-test linkage: the projected 0644 receipts of scripts/offsite-backup.mjs carry the bundle fingerprint
# (bundle_sha256) of the latest protected backup and of the bundle the last isolated restore test used.
OFFSITE_EVIDENCE = '.local-state/offsite-backup-evidence/'
RECEIPT_KEYS = {'origin', 'recorder_included', 'status', 'finished_at', 'components', 'backup_timestamp', 'bundle_capture_at', 'bundle_sha256',
                'capture_verified', 'remote_verified', 'protected'}


def offsite_receipt(root, name):
    try:
        path = root / OFFSITE_EVIDENCE / name
        if path.is_symlink() or path.stat().st_size > 2048:
            return None
        pairs = [part.split('=', 1) for part in path.read_text().split()]
        fields = dict(pairs)
        if len(fields) != len(pairs):
            return None
    except (OSError, ValueError, UnicodeError):
        return None
    out = {k: v for k, v in fields.items() if k in RECEIPT_KEYS and re.fullmatch(r'[A-Za-z0-9:.+_-]{1,64}', v)}
    if out.get('origin') not in ('daily', 'manual', 'recovery'):
        out.pop('origin', None)
    if 'bundle_sha256' in out and not re.fullmatch(r'[0-9a-f]{64}', out['bundle_sha256']):
        out.pop('bundle_sha256')
    return out


def restore_linkage(root, end):
    backup, test = offsite_receipt(root, 'offsite-backup-last-success'), offsite_receipt(root, 'offsite-restore-test-last')
    if backup is None or test is None:
        return {'state': 'unknown', 'collection_error': 'offsite_receipt_missing' if backup is None else 'restore_test_receipt_missing'}
    backup_fp, test_fp = backup.get('bundle_sha256'), test.get('bundle_sha256')
    backup_at, test_at = stamp(backup.get('finished_at')), stamp(test.get('finished_at'))
    if test.get('status') != 'success':
        linkage = 'last_restore_test_failed'
    elif not test_fp:
        linkage = 'restore_test_bundle_unidentified'
    elif not backup_fp:
        linkage = 'latest_backup_bundle_unidentified'
    elif test_fp == backup_fp:
        linkage = 'restore_test_covers_latest_backup'
    else:
        linkage = 'restore_test_covers_an_older_bundle'
    return {'state': 'observed', 'linkage': linkage, 'latest_backup': {
                'finished_at': utc(backup_at) if backup_at else None, 'bundle_sha256': backup_fp,
                'bundle_capture_at': backup.get('bundle_capture_at'), 'components': backup.get('components'),
                'origin': backup.get('origin'),
                'recorder_included': {'true': True, 'false': False}.get(backup.get('recorder_included')),
                'remote_verified': backup.get('remote_verified') == 'true'},
            'last_restore_test': {'finished_at': utc(test_at) if test_at else None, 'status': test.get('status'),
                                  'bundle_sha256': test_fp, 'bundle_capture_at': test.get('bundle_capture_at'),
                                  'components': test.get('components'), 'origin': test.get('origin')},
            'restore_test_age_seconds': round(end - test_at) if test_at else None,
            'coverage': ['producer_projected_receipts', 'fingerprint_equality_only', 'isolated_file_restore_not_full_recovery']}


def location_decision_records(root, end):
    context = safe_source(root, PEOPLE_CONTEXT, 65536)
    decisions = (context or {}).get('canonical_location_decisions_v1')
    roles = {}
    for role in ('resident_primary', 'resident_secondary'):
        row = decisions.get(role) if type(decisions) is dict else None
        decided = epoch_ms(row.get('updated_at'), end) if type(row) is dict else None
        index = row.get('selected_index') if type(row) is dict else None
        if decided is None or 'selected_index' not in row or (index is not None and (type(index) is not int or index not in (0, 1))):
            roles[role] = {'evidence': 'unknown', 'reason': 'persisted_decision_missing_or_invalid',
                           'decided_at': None, 'selected_source': 'unknown', 'location_observed_at': None}
            continue
        position = epoch_ms(row.get('observed_at'), end + 60)
        roles[role] = {'evidence': 'nodered_persistent_context', 'reason': 'selection_reason_not_persisted',
                       'decided_at': utc(decided), 'selected_source': 'none' if index is None else ('companion_app', 'icloud')[index],
                       'location_observed_at': utc(position) if position is not None and position >= 946684800 else None}
    state = 'observed' if all(row['decided_at'] for row in roles.values()) else 'partial' if any(
        row['decided_at'] for row in roles.values()) else 'unknown'
    return {'state': state, 'roles': roles,
            'collection_error': None if state == 'observed' else 'nodered_decision_evidence_incomplete'}


def infrastructure(root, args, end):
    view = args['view']
    if view == 'mqtt_probe':
        return mqtt_probe(MQTT_PROBE, end)
    if view == 'critical_flow_records':
        return critical_flow_records(root, end)
    if view == 'location_decision_records':
        return location_decision_records(root, end)
    if view == 'restore_linkage':
        return restore_linkage(root, end)
    if view == 'automation_runs':
        try:
            zone = ZoneInfo(os.environ.get('ZIGBEE_LOG_TZ', 'UTC'))
        except ZoneInfoNotFoundError:
            return {'state': 'unavailable', 'collection_error': 'zigbee_log_timezone_unavailable', 'runs': []}
        return automation_runs(root, end, zone)
    if view == 'host':
        return host_report(root, end)
    if view == 'zigbee_network':
        return zigbee_network(root, end)
    if view == 'expected_flows':
        flows = safe_source(root, TABS, 8 * 1024 * 1024, list)
        if not flows or any(type(node) is not dict for node in flows):
            return {'state': 'unknown', 'collection_error': 'expected_flows_unavailable'}
        raw = json.dumps(flows, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
        return {'state': 'observed', 'sha256': hashlib.sha256(raw.encode()).hexdigest(),
                'total_nodes': len(flows), 'coverage': ['saved_flows_only', 'not_loaded_runtime']}
    if view == 'recorder_cycle':
        data = safe_source(root, RECORDER_CONTEXT, 65536)
        active = (data or {}).get('recorder_retention_active_cycle_v1')
        cycle_id = active.get('id') if type(active) is dict else None
        if type(cycle_id) is not str or not re.fullmatch(r'[0-9]{13}', cycle_id) or int(cycle_id) / 1000 > end:
            return {'state': 'unknown', 'collection_error': 'recorder_cycle_receipt_unavailable'}
        phase = active.get('phase')
        acknowledged = phase in ('repack_skipped', 'repack_queued')
        return {'state': 'observed' if acknowledged else 'partial',
                'cycle_started_at': utc(int(cycle_id) / 1000),
                'phase': phase if phase in ('purging', 'repack_skipped', 'repack_queued') else 'unknown',
                'queue_readback_ready': True if acknowledged else None,
                'repack_execution_proven': False,
                'coverage': ['last_persistent_production_cycle_only', 'terminal_policy_decision_not_service_completion']}
    context = safe_source(root, ZIGBEE_CONTEXT, 1048576)
    outages = (context or {}).get('zigbee_component_outages_v1')
    if type(outages) is not dict:
        return {'state': 'unknown', 'collection_error': 'zigbee_outage_history_unavailable', 'items': []}
    start = stamp(args['window_start'])
    counts = {}
    omitted = 0
    for records in outages.values():
        if type(records) is not list:
            omitted += 1
            continue
        for item in records:
            at = stamp(item.get('start')) if type(item) is dict else None
            if at is None:
                omitted += 1
            elif start <= at <= end:
                counts[at] = counts.get(at, 0) + 1
    return {'state': 'partial', 'items': [{'at': utc(at), 'count': counts[at]} for at in sorted(counts)[-64:]],
            'omitted_or_invalid_rows': omitted, 'omitted_timestamp_groups': max(0, len(counts) - 64),
            'coverage': ['retained_outage_starts_only', 'retention_and_upstream_loss_not_measured', 'no_device_names']}


def handle(request, root=ROOT, now=None):
    now = time.time() if now is None else now
    if type(request) is not dict or set(request) != {'name', 'arguments'}:
        return {'state': 'refused', 'reason': 'invalid_parameters'}
    name, args = request['name'], request['arguments']
    if name == 'infrastructure_observation':
        if type(args) is not dict or args.get('host') != 'raspberry':
            return {'state': 'refused', 'reason': 'invalid_parameters'}
        view = args.get('view')
        if view == 'zigbee_outages':
            start, end = stamp(args.get('window_start')), stamp(args.get('window_end'))
            valid = (set(args) == {'host', 'view', 'window_start', 'window_end'} and start is not None and end is not None
                     and now - 86400 <= end <= now + 2 and 0 < end - start <= 14400)
        else:
            end = now
            valid = view in ('expected_flows', 'recorder_cycle', 'host', 'zigbee_network', 'automation_runs', 'mqtt_probe', 'critical_flow_records', 'restore_linkage', 'location_decision_records') and set(args) == {'host', 'view'}
        if not valid:
            return {'state': 'refused', 'reason': 'invalid_parameters'}
        try:
            return {'source': 'fixed_household_diagnostic_sources', 'observed_at': utc(now),
                    **infrastructure(root, args, end)}
        except (ValueError, OSError, UnicodeError, OverflowError, AttributeError, TypeError):
            return {'state': 'unknown', 'collection_error': 'diagnostic_source_invalid', 'observed_at': utc(now)}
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
