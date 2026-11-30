"""Fixed read-only host facts. No commands, credentials, repairs or public listener."""
import collections
import datetime
import hashlib
import http.client
import json
import os
from pathlib import Path
import resource
import re
import socket
import sqlite3
import stat
import subprocess
import threading
import time
import urllib.parse

DESTINATION = Path('/mnt/data/docker/nodered/.host-health-observer')
RESOURCE_PERIOD_SECONDS = 20
REPORT_PERIOD_SECONDS = 10
RECORDER_PERIOD_SECONDS = 120
RECORDER_WINDOW_SECONDS = 24 * 3600
RECORDER_DB = Path('/mnt/data/docker/homeassistant/home-assistant_v2.db')
BACKUP_RECEIPTS = Path('/mnt/data/docker/.local-state/offsite-backup-evidence')
SCHEDULES = ('raspberry-mcp-collect.timer', 'raspberry-nodered-admin-drift.timer',
             'raspberry-nodered-admin-repin.timer', 'raspberry-router-collect.timer')
LOAD_ENTITY = 'sensor.raspberry_pi_load_1m'
SERVICES = frozenset(('homeassistant', 'nodered', 'mosquitto', 'portainer',
    'appdaemon', 'matter_server', 'zigbee2mqtt', 'ai-bridge',
    'docs-review-scheduler', 'kia-uvo-codex-merge'))
UNITS = {'docker.service': 'docker', 'raspberry-procmon.service': 'procmon',
    'raspberry-mcp-collect.service': 'mcp_collection',
    'raspberry-host-heartbeat.service': 'external_heartbeat',
    'raspberry-mcp-events.service': 'events',
    'raspberry-ha-notices.service': 'ha_notices',
    'raspberry-host-observation.service': 'host_observation'}
JOBS = {'39f53479d3a045ac8e11786248231fbf': 'started',
    '9d1aaa27d60140bd96365438aad20286': 'stopped',
    'be02cf6855d2428ba40df7e9d022f03d': 'failed'}
DOCKER_ACTIONS = frozenset(('start', 'die', 'restart', 'destroy',
    'health_status: healthy', 'health_status: unhealthy', 'health_status: starting'))


def iso(value=None):
    return datetime.datetime.fromtimestamp(time.time() if value is None else value,
        datetime.timezone.utc).isoformat(timespec='milliseconds')


def docker_event(value, now, observed_monotonic=None, clock_stable=True):
    if not isinstance(value, dict) or value.get('Type') != 'container':
        return None
    actor = value.get('Actor')
    if not isinstance(actor, dict) or not isinstance(actor.get('Attributes'), dict):
        return None
    attrs = actor['Attributes']
    service, action, nano = attrs.get('com.docker.compose.service'), value.get('Action'), value.get('timeNano')
    # Compose-built images can carry these labels into unrelated test containers.
    # All reviewed services have an explicit canonical container_name.
    if (attrs.get('com.docker.compose.project') != 'docker' or service not in SERVICES
            or attrs.get('name') != service
            or action not in DOCKER_ACTIONS or type(nano) is not int or nano <= 0):
        return None
    occurred = nano / 1_000_000_000
    if occurred > now + 1 or now - occurred > 60:
        raise ValueError('source_clock_or_replay_window')
    identity = hashlib.sha256(json.dumps(['docker', actor.get('ID'), service,
        action, nano], separators=(',', ':')).encode()).hexdigest()
    return {'id': identity, 'source': 'docker', 'service': service,
        'action': action, 'occurred_at': iso(occurred), 'observed_at': iso(now),
        'source_to_observer_ms': round((now - occurred) * 1000, 3) if now >= occurred and clock_stable else None,
        'observer_monotonic_seconds': observed_monotonic, 'source_clock_ordered': now >= occurred if clock_stable else None}


def journal_event(value, now, observed_monotonic=None, clock_stable=True):
    if not isinstance(value, dict):
        return None
    service, action = UNITS.get(value.get('UNIT')), JOBS.get(value.get('MESSAGE_ID'))
    if not service or not action:
        return None
    try:
        occurred = int(value['__REALTIME_TIMESTAMP']) / 1_000_000
    except (KeyError, TypeError, ValueError):
        raise ValueError('missing_source_time') from None
    if occurred > now + 1 or now - occurred > 60:
        raise ValueError('source_clock_or_replay_window')
    identity = hashlib.sha256(json.dumps(['systemd', value.get('__CURSOR'), service,
        action, value['__REALTIME_TIMESTAMP']], separators=(',', ':')).encode()).hexdigest()
    return {'id': identity, 'source': 'systemd', 'service': service, 'action': action,
        'occurred_at': iso(occurred), 'observed_at': iso(now),
        'source_to_observer_ms': round((now - occurred) * 1000, 3) if now >= occurred and clock_stable else None,
        'observer_monotonic_seconds': observed_monotonic, 'source_clock_ordered': now >= occurred if clock_stable else None}


def procmon_accounting(value, now=None, run=subprocess.run):
    """Fixed systemd read after a real collector transition; never controls a unit."""
    invocation = value.get('INVOCATION_ID') if isinstance(value, dict) else None
    base = {'source': 'procmon_unit_accounting_v1', 'schema': 1, 'observed_at': iso(now),
        'state': 'unknown', 'collection_error': 'invocation_identity_unavailable',
        'collector_invocation_id_sha256': None, 'cpu_usage_ns': None,
        'memory_peak_bytes': None, 'memory_collection_error': 'not_reported',
        'started_monotonic_us': None, 'exited_monotonic_us': None, 'unit_result': 'unknown',
        'coverage': 'native_collector_unit_cgroup_CPU;memory_may_be_unavailable;not_full_goal'}
    if not isinstance(invocation, str) or re.fullmatch('[a-f0-9]{32}', invocation) is None:
        return base
    base['collector_invocation_id_sha256'] = hashlib.sha256(invocation.encode()).hexdigest()
    try:
        result = run(['/usr/bin/prlimit', '--as=536870912', '/usr/bin/systemctl', 'show',
            'raspberry-procmon.service',
            '--property=InvocationID,CPUUsageNSec,MemoryPeak,ExecMainStartTimestampMonotonic,ExecMainExitTimestampMonotonic,Result',
            '--no-pager'], capture_output=True, timeout=2,
            env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', 'SYSTEMD_COLORS': '0'})
        if result.returncode != 0 or len(result.stdout) > 4096 or len(result.stderr) > 4096:
            raise ValueError('unit_accounting_unavailable')
        properties = {}
        for line in result.stdout.decode('ascii', 'strict').splitlines():
            key, sep, content = line.partition('=')
            if not sep or key in properties:
                raise ValueError('unit_accounting_invalid')
            properties[key] = content
        if properties.get('InvocationID') != invocation:
            raise ValueError('unit_invocation_changed')
        def counter(name, optional=False):
            text = properties.get(name)
            if optional and text in (None, '[not set]', '18446744073709551615'):
                return None
            if not isinstance(text, str) or re.fullmatch('[0-9]{1,18}', text) is None:
                raise ValueError('unit_accounting_invalid')
            return int(text)
        cpu = counter('CPUUsageNSec');started = counter('ExecMainStartTimestampMonotonic')
        exited = counter('ExecMainExitTimestampMonotonic');memory = counter('MemoryPeak', True)
        if not 0 < started <= exited:
            raise ValueError('unit_accounting_dates_invalid')
        outcome = properties.get('Result')
        base.update(state='observed', collection_error=None, cpu_usage_ns=cpu,
            memory_peak_bytes=memory, memory_collection_error=None if memory is not None else 'memory_controller_or_metric_unavailable',
            started_monotonic_us=started, exited_monotonic_us=exited,
            unit_result=outcome if outcome in ('success', 'exit-code', 'signal', 'timeout', 'core-dump', 'resources', 'start-limit-hit') else 'unknown')
    except (OSError, ValueError, UnicodeError, subprocess.SubprocessError):
        base['collection_error'] = 'unit_accounting_unavailable_or_identity_conflicting'
    return base


def emit_accounting(value):
    raw = (json.dumps(value, separators=(',', ':'), allow_nan=False) + '\n').encode()
    if len(raw) > 768:
        raise ValueError('accounting_frame_limit')
    os.write(2, raw)


def resource_sample(previous=None):
    errors, data = [], {}
    def read(label, fn):
        try:
            data[label] = fn()
        except (OSError, ValueError, KeyError, ZeroDivisionError, StopIteration, OverflowError):
            data[label] = None
            errors.append(label)
    read('memory_available_bytes', lambda: int(next(line.split()[1] for line in
        Path('/proc/meminfo').read_text().splitlines() if line.startswith('MemAvailable:'))) * 1024)
    read('memory_total_bytes', lambda: int(next(line.split()[1] for line in
        Path('/proc/meminfo').read_text().splitlines() if line.startswith('MemTotal:'))) * 1024)
    read('disk_used_percent', lambda: round(100 * (1 - os.statvfs('/').f_bavail / os.statvfs('/').f_blocks), 3))
    read('inodes_used_percent', lambda: round(100 * (1 - os.statvfs('/').f_favail / os.statvfs('/').f_files), 3))
    read('temperature_celsius', lambda: int(Path('/sys/class/thermal/thermal_zone0/temp').read_text()) / 1000)
    read('oom_kill_count', lambda: int(next(line.split()[1] for line in
        Path('/proc/vmstat').read_text().splitlines() if line.startswith('oom_kill '))))
    read('cpu_ticks', lambda: [int(x) for x in Path('/proc/stat').read_text().splitlines()[0].split()[1:9]])
    ticks = data.pop('cpu_ticks')
    data['cpu_busy_percent'] = None
    if ticks and previous and len(previous) == len(ticks):
        delta = [a - b for a, b in zip(ticks, previous)]
        if min(delta) >= 0 and sum(delta) > 0:
            data['cpu_busy_percent'] = round(100 * (1 - (delta[3] + delta[4]) / sum(delta)), 3)
    return {'observed_at': iso(), 'data': data, 'collection_errors': errors}, ticks


def read_swap():
    try:
        fields = {key: int(value.split()[0]) for line in Path('/proc/meminfo').read_text().splitlines()
                  for key, _, value in [line.partition(':')] if key in ('SwapTotal', 'SwapFree')}
        if 0 <= fields['SwapFree'] <= fields['SwapTotal']:
            return 1024 * (fields['SwapTotal'] - fields['SwapFree'])
    except (OSError, KeyError, ValueError):
        pass
    return None


def recorder_projection(now, path=RECORDER_DB):
    """Publish lifecycle times and one approved host metric's oldest retained timestamp."""
    start = now - RECORDER_WINDOW_SECONDS
    out = {'observed_at': iso(now), 'window_start': iso(start), 'window_end': iso(now),
           'state': 'unknown', 'items': [], 'oldest_host_load_record_at': None, 'collection_error': None}
    connection = None
    try:
        connection = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=.1)
        connection.execute('PRAGMA query_only=ON')
        deadline = time.monotonic() + .15
        connection.set_progress_handler(lambda: time.monotonic() >= deadline, 200)
        bounds = [datetime.datetime.fromtimestamp(value, datetime.timezone.utc).strftime('%Y-%m-%d %H:%M:%S.%f')
                  for value in (start, now)]
        rows = connection.execute(
            'SELECT start FROM recorder_runs INDEXED BY ix_recorder_runs_start_end '
            'WHERE start BETWEEN ? AND ? ORDER BY start DESC LIMIT 33', bounds).fetchall()
        for row, in reversed(rows[:32]):
            stamp = datetime.datetime.fromisoformat(row).replace(tzinfo=datetime.timezone.utc)
            if start <= stamp.timestamp() <= now:
                out['items'].append(iso(stamp.timestamp()))
        out['state'] = 'observed' if len(out['items']) == len(rows) else 'partial'
        oldest = connection.execute(
            'SELECT last_updated_ts FROM states INDEXED BY ix_states_metadata_id_last_updated_ts '
            'WHERE metadata_id=(SELECT metadata_id FROM states_meta WHERE entity_id=?) '
            'AND last_updated_ts IS NOT NULL ORDER BY last_updated_ts LIMIT 1', (LOAD_ENTITY,)).fetchone()
        if oldest and type(oldest[0]) in (int, float) and 0 < oldest[0] <= now:
            out['oldest_host_load_record_at'] = iso(oldest[0])
    except (ValueError, TypeError, OverflowError, sqlite3.Error):
        out['state'] = 'partial' if out['items'] else 'unknown'
        out['collection_error'] = 'indexed_recorder_read_unavailable'
    finally:
        if connection is not None:
            connection.close()
    return out


def backup_receipt(path, now):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as file:
            entry = os.fstat(fd)
            if not stat.S_ISREG(entry.st_mode) or entry.st_nlink != 1 or entry.st_size > 8192:
                return {}
            raw = file.read(8193)
            if len(raw) > 8192:
                return {}
    except OSError:
        return {}
    fields = dict(re.findall(rb'\b([a-z][a-z0-9_]*)=([^\s]+)', raw))
    if fields.get(b'status') != b'success' or not re.fullmatch(rb'[1-9][0-9]{0,3}', fields.get(b'components', b'')):
        return {}
    result = {}
    for key in ('finished_at', 'backup_timestamp', 'bundle_capture_at'):
        try:
            parsed = datetime.datetime.fromisoformat(fields.get(key.encode(), b'').decode().replace('Z', '+00:00'))
            if parsed.tzinfo and 0 < parsed.timestamp() <= now:
                result[key] = iso(parsed.timestamp())
        except (ValueError, UnicodeError, OverflowError):
            continue
    if not result.get('finished_at'):
        return {}
    digest = fields.get(b'bundle_sha256', b'')
    if result.get('bundle_capture_at', '~') <= result['finished_at'] and re.fullmatch(rb'[a-f0-9]{64}', digest):
        result['bundle_sha256'] = digest.decode()
    result['protected_copy'] = (
        result.get('backup_timestamp', '~') <= result['finished_at']
        and all(fields.get(key) == b'true' for key in (b'capture_verified', b'remote_verified', b'protected')))
    return result


def backup_projection(now, directory=BACKUP_RECEIPTS):
    copy = backup_receipt(directory/'offsite-backup-last-success', now)
    restore = backup_receipt(directory/'offsite-restore-test-last', now)
    comparable = copy.get('protected_copy') and copy.get('bundle_sha256') and restore.get('bundle_sha256')
    return {
        'state': ('same_bundle' if copy['bundle_sha256'] == restore['bundle_sha256'] else 'different_bundle')
                 if comparable else 'unknown',
        'collection_error': None if comparable else 'comparable_verified_receipts_unavailable',
        'capture_at': copy.get('bundle_capture_at') if copy.get('protected_copy') else None,
        'remote_created_at': copy.get('backup_timestamp') if copy.get('protected_copy') else None,
        'remote_verified_at': copy.get('finished_at') if copy.get('protected_copy') else None,
        'restored_capture_at': restore.get('bundle_capture_at'), 'restore_finished_at': restore.get('finished_at'),
        'exact_remote_download_restoration_proven': False,
    }


def scheduled_jobs(run=subprocess.run):
    result = run(['/usr/bin/systemctl', 'list-timers', '--all', '--no-legend', '--no-pager', '--plain', *SCHEDULES],
                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=2, check=True, encoding='utf8',
                 env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', 'TZ': 'UTC'})
    if len(result.stdout) > 8192:
        raise ValueError('schedule_output_limit')
    items = []
    for line in result.stdout.strip().splitlines():
        fields = line.split()
        if len(fields) < 2 or fields[-2] not in SCHEDULES:
            continue
        schedule = re.findall(r'[A-Z][a-z]{2} \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC', line)
        times = [datetime.datetime.strptime(value, '%a %Y-%m-%d %H:%M:%S UTC').replace(tzinfo=datetime.timezone.utc).isoformat()
                 for value in schedule]
        if line.lstrip().startswith('-'):
            times.insert(0, None)
        next_at, last_at = (times + [None, None])[:2]
        items.append({'timer': fields[-2], 'next_trigger_at': next_at, 'last_trigger_at': last_at})
    return {'state': 'observed' if len(items) == len(SCHEDULES) else 'partial', 'items': items,
            'coverage': ['fixed_systemd_timers_only', 'last_trigger_is_not_success',
                         'systemd_projects_monotonic_and_calendar_timers_to_wall_time']}


class DockerConnection(http.client.HTTPConnection):
    def __init__(self):
        super().__init__('localhost', timeout=3)

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect('/run/docker.sock')


class State:
    def __init__(self):
        self.lock = threading.Lock()
        self.events = collections.deque(maxlen=64)
        self.seen = collections.deque(maxlen=256)
        self.sources = {key: {'state': 'unknown', 'collection_error': 'starting'} for key in ('docker', 'systemd')}
        self.sequence, self.dropped, self.generation = 0, 0, 0
        self.source_event_counts = {key: 0 for key in ('docker', 'systemd')}
        self.source_fault_counts = {key: 0 for key in ('docker', 'systemd')}
        self.clock_previous = None
        self.clock_change_count, self.clock_uncertain_until = 0, 0

    def clock(self, wall=None, mono=None):
        with self.lock:
            wall = time.time() if wall is None else wall
            mono = time.monotonic() if mono is None else mono
            if self.clock_previous is None or mono >= self.clock_previous[1]:
                if self.clock_previous and abs((wall-self.clock_previous[0]) - (mono-self.clock_previous[1])) > 1:
                    self.clock_change_count += 1
                    self.clock_uncertain_until = mono + 60
                    self.generation += 1
                self.clock_previous = (wall, mono)
            return wall, mono, mono >= self.clock_uncertain_until

    def health(self, source, state, error=None):
        with self.lock:
            value = {'state': state, 'collection_error': error}
            if self.sources[source] != value:
                if state != 'connected':
                    self.source_fault_counts[source] += 1
                self.sources[source] = value
                self.generation += 1

    def add(self, event):
        if event is None:
            return
        with self.lock:
            if event['id'] in self.seen:
                return
            self.seen.append(event['id'])
            self.sequence += 1
            self.source_event_counts[event['source']] += 1
            if len(self.events) == self.events.maxlen:
                self.dropped += 1
            self.events.append({**event, 'sequence': self.sequence})
            self.generation += 1


def docker_watch(state):
    filters = urllib.parse.quote(json.dumps({'type': ['container'],
        'label': ['com.docker.compose.project=docker']}), safe='')
    while True:
        connection = DockerConnection()
        try:
            connection.request('GET', '/events?since=' + str(int(time.time()) - 2) + '&filters=' + filters)
            response = connection.getresponse()
            if response.status != 200:
                raise ValueError('docker_response')
            connection.sock.settimeout(None)
            state.health('docker', 'connected')
            while True:
                line = response.readline(65537)
                if not line or len(line) > 65536:
                    raise ValueError('docker_stream')
                state.add(docker_event(json.loads(line), *state.clock()))
        except Exception:
            state.health('docker', 'unknown', 'stream_unavailable_or_invalid')
        finally:
            connection.close()
        time.sleep(3)


def journal_watch(state):
    command = ['/usr/bin/prlimit', '--as=536870912', '/usr/bin/journalctl',
        '--follow', '--no-pager', '--output=json', '--since=now', '_PID=1',
        '--output-fields=__REALTIME_TIMESTAMP,__CURSOR,UNIT,MESSAGE_ID,INVOCATION_ID']
    while True:
        child = None
        try:
            child = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            state.health('systemd', 'connected')
            while True:
                line = child.stdout.readline(8193)
                if not line or len(line) > 8192:
                    raise ValueError('journal_stream')
                value = json.loads(line)
                event = journal_event(value, *state.clock())
                state.add(event)
                if event and event['service'] == 'procmon' and event['action'] in ('started', 'failed'):
                    # The event reaches the report before this bounded metadata
                    # query. No command, path or unit comes from an MCP caller.
                    emit_accounting(procmon_accounting(value))
        except Exception:
            state.health('systemd', 'unknown', 'stream_unavailable_or_invalid')
        finally:
            if child is not None:
                child.terminate()
                try:
                    child.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=2)
                child.stdout.close()
        time.sleep(3)


def atomic_report(directory, value):
    raw = (json.dumps(value, separators=(',', ':'), allow_nan=False) + '\n').encode()
    if len(raw) > 65536:
        raise ValueError('report_limit')
    fd = os.open('report.json.tmp', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW,
        0o644, dir_fd=directory)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != 0:
            raise ValueError('unsafe_report')
        os.fchmod(fd, 0o644)
        os.ftruncate(fd, 0)
        with os.fdopen(os.dup(fd), 'wb') as stream:
            stream.write(raw)
            stream.flush()
    finally:
        os.close(fd)
    # This is a replaceable, volatile cache, not a durable event journal.
    # Flushing the complete userspace buffer before rename preserves atomic
    # visibility without making every publication wait for storage durability.
    os.rename('report.json.tmp', 'report.json', src_dir_fd=directory, dst_dir_fd=directory)
    return len(raw)


def main():
    if os.geteuid() != 0:
        raise ValueError('fixed_root_service_required')
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_AS, (128 * 1048576, 512 * 1048576))
    directory = os.open(DESTINATION, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    info = os.fstat(directory)
    if info.st_uid != 0 or info.st_gid != 0 or stat.S_IMODE(info.st_mode) != 0o755:
        raise ValueError('unsafe_report_directory')
    boot = hashlib.sha256(Path('/proc/sys/kernel/random/boot_id').read_bytes()).hexdigest()
    state, previous, metrics, total_bytes = State(), None, None, 0
    instance = hashlib.sha256(os.urandom(32)).hexdigest()
    recorder, backups, timers = None, None, None
    last_recorder_read = -RECORDER_PERIOD_SECONDS
    swap_samples = collections.deque(maxlen=48)
    for function in (docker_watch, journal_watch):
        threading.Thread(target=function, args=(state,), daemon=True).start()
    last_sample, last_write, generation = 0, 0, -1
    sample_sequence = 0
    while True:
        _, monotonic, _ = state.clock()
        if monotonic - last_recorder_read >= RECORDER_PERIOD_SECONDS:
            recorder_now = time.time()
            recorder = recorder_projection(recorder_now)
            backups = backup_projection(recorder_now)
            try:
                timers = scheduled_jobs()
            except (OSError, ValueError, subprocess.SubprocessError):
                timers = {'state': 'unknown', 'collection_error': 'fixed_timer_inventory_unavailable', 'items': []}
            last_recorder_read = monotonic
        if monotonic - last_sample >= RESOURCE_PERIOD_SECONDS:
            metrics, previous = resource_sample(previous)
            swap_samples.append({'at': metrics['observed_at'], 'used_bytes': read_swap()})
            sample_sequence += 1
            metrics['sample_sequence'] = sample_sequence
            metrics['sampled_monotonic_seconds'] = time.monotonic()
            last_sample = monotonic
        with state.lock:
            changed = generation != state.generation
            if monotonic - last_write >= REPORT_PERIOD_SECONDS or changed and monotonic - last_write >= .25:
                report = {'schema_version': 1, 'source': 'fixed_readonly_host_observer',
                    'observed_at': iso(), 'boot_id_sha256': boot, 'instance_id': instance,
                    'sequence': state.sequence, 'evicted_event_records': state.dropped,
                    'sources': dict(state.sources), 'events': list(state.events),
                    'resources': metrics, 'bytes_written_before_report': total_bytes,
                    'additional_read_evidence_v1': {'recorder': recorder, 'backup_lineage': backups,
                                                    'swap_samples': list(swap_samples), 'scheduled_jobs': timers},
                    'timing_v1': {'version': 1, 'report_monotonic_seconds': time.monotonic(),
                        'resource_sample_sequence': sample_sequence,
                        'resource_sampled_monotonic_seconds': metrics['sampled_monotonic_seconds'],
                        'source_event_counts': dict(state.source_event_counts),
                        'source_fault_counts': dict(state.source_fault_counts),
                        'clock_change_count': state.clock_change_count,
                        'clock_stable': time.monotonic() >= state.clock_uncertain_until,
                        'resource_period_seconds': RESOURCE_PERIOD_SECONDS,
                        'idle_report_period_seconds': REPORT_PERIOD_SECONDS},
                    'producer_cost': {'self_cpu_seconds': round(resource.getrusage(resource.RUSAGE_SELF).ru_utime +
                        resource.getrusage(resource.RUSAGE_SELF).ru_stime, 6),
                        'self_peak_rss_bytes': resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024,
                        'scope': 'producer_self_only_not_journal_child_or_24h'},
                    'full_latency_acceptance': False, 'assistant_execution_proven': False,
                    'coverage': ['allowlisted_project_container_transitions',
                        'allowlisted_system_manager_unit_transitions', 'host_resource_samples',
                        'no_private_messages_logs_or_credentials', 'no_repairs_or_notifications',
                        'ring_not_a_durable_event_archive', 'no_PC_off_or_24h_acceptance']}
                generation = state.generation
            else:
                report = None
        if report is not None:
            total_bytes += atomic_report(directory, report)
            last_write = monotonic
        time.sleep(.1)


if __name__ == '__main__':
    main()
