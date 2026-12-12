"""Fixed collector recovery and maintenance incident ledger for Eva (one request per socket connection).

Catalogue: the read-only producers whose evidence Eva and household status consume. The only effect is starting the
collector's own oneshot unit once, exactly as its timer does. The external heartbeat is observed only (a run sends a
real request to the provider). No shell, paths, units or arguments from the caller.

Procedure: status (observe) -> plan (preconditions, preview, operation id valid 15 min) -> apply (re-check, start once,
bounded post-test on the producer's own evidence) -> reconcile (observation only; never starts anything again).
An operation whose outcome was not recorded stays outcome_unknown and blocks further attempts for that incident; it is
settled only by fresh evidence. One attempt per incident, three per collector and six in total per rolling 24 h,
30 minutes apart per collector.

Incident ledger: a stale or failing collector opens one incident (repeated detections only count, never duplicate);
fresh evidence closes it as recovered after our operation or by the natural run. `--observe` (timer) keeps the ledger
current without anyone reading it.
"""
import fcntl
import json
import os
import re
import secrets
import socket
import stat
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

STATE = Path('/var/lib/raspberry-collector-recovery')
TOOL = 'collector_recovery'
STEPS = ('status', 'plan', 'apply', 'reconcile')
PLAN_SECONDS = 900
SPACING_SECONDS = 1800
PER_COLLECTOR_24H = 3
TOTAL_24H = 6
POST_TEST_SECONDS = 25
MIN_MEMORY_BYTES = 1 << 30
MAX_INCIDENTS = 64
MAX_OPERATIONS = 64
OPERATION = re.compile(r'[0-9a-f]{32}')

# name -> evidence file, timestamp reader, freshness rule (seconds since the producer's own timestamp), unit, timer,
# whether recovery may start the unit.
COLLECTORS = {
    'mcp_snapshot': {'path': '/run/raspberry-mcp/snapshot.json', 'field': 'observed_at', 'stale_after': 300,
                     'cadence_seconds': 55, 'unit': 'raspberry-mcp-collect.service', 'timer': 'raspberry-mcp-collect.timer',
                     'recoverable': True, 'consumers': ['service_health', 'household_status_read']},
    'router': {'path': '/mnt/data/docker/homeassistant/.router-status/snapshot.json', 'field': 'observed_at', 'stale_after': 900,
               'cadence_seconds': 300, 'unit': 'raspberry-router-collect.service', 'timer': 'raspberry-router-collect.timer',
               'recoverable': True, 'consumers': ['router_read', 'household_status_read', 'sensor.roteador_internet']},
    'throttling': {'path': '/mnt/data/docker/homeassistant/.throttling-status/status.json', 'field': 'collected_at',
                   'stale_after': 300, 'cadence_seconds': 60, 'unit': 'raspberry-throttling-collect.service',
                   'timer': 'raspberry-throttling-collect.timer', 'recoverable': True,
                   'consumers': ['sensor.raspberry_pi_throttled_hex', 'household_status_read']},
    'mqtt_probe': {'path': '/run/raspberry-mqtt-probe/result.json', 'field': 'observed_at', 'stale_after': 600,
                   'cadence_seconds': 300, 'unit': 'raspberry-mqtt-probe.service', 'timer': 'raspberry-mqtt-probe.timer',
                   'recoverable': True, 'consumers': ['infrastructure_read view=mqtt_probe', 'household_status_read']},
    'external_heartbeat': {'path': '/var/lib/private/raspberry-host-heartbeat/status.json', 'field': 'last_sample_observed_at',
                           'stale_after': 300, 'cadence_seconds': 60, 'unit': 'raspberry-host-heartbeat.service',
                           'timer': 'raspberry-host-heartbeat.timer', 'recoverable': False,
                           'not_recoverable_reason': 'a_run_sends_a_real_request_to_the_external_provider',
                           'consumers': ['external_provider_alert']},
}


def utc(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat() if type(ts) in (int, float) else None


def parse_time(value, *, require_offset=False):
    if not require_offset and type(value) in (int, float) and value > 0:
        return float(value)
    if type(value) is str and len(value) <= 40:
        try:
            parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
            return parsed.timestamp() if not require_offset or parsed.utcoffset() is not None else None
        except ValueError:
            return None
    return None


def read_evidence(name, now):
    """Only the producer timestamp (and, for the heartbeat, its closed sample state) leaves the file."""
    spec = COLLECTORS[name]
    try:
        fd = os.open(spec['path'], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_size > 65536:
                return {'state': 'unknown', 'reason': 'evidence_file_invalid'}
            data = json.loads(os.read(fd, 65537))
        finally:
            os.close(fd)
    except FileNotFoundError:
        return {'state': 'stale', 'reason': 'evidence_missing', 'observed_at': None, 'age_seconds': None}
    except (OSError, ValueError):
        return {'state': 'unknown', 'reason': 'evidence_unreadable'}
    at = parse_time(data.get(spec['field']), require_offset=name == 'router') if type(data) is dict else None
    if at is None:
        return {'state': 'unknown', 'reason': 'evidence_timestamp_invalid'}
    if name == 'router' and at > now:
        return {'state': 'unknown', 'reason': 'evidence_timestamp_in_future'}
    age = round(max(0.0, now - at), 1)
    out = {'observed_at': utc(at), 'age_seconds': age, 'observed_ts': at}
    if name == 'router' and (now - at >= spec['stale_after'] or data.get('available') is not True):
        return dict(out, state='stale', reason='router_snapshot_unavailable_or_stale')
    if age > spec['stale_after']:
        return dict(out, state='stale', reason='evidence_older_than_stale_after')
    if name == 'external_heartbeat' and data.get('last_sample_state') != 'provider_accepted':
        state = data.get('last_sample_state') if data.get('last_sample_state') in ('uncertain', 'failed', 'http_refused') else 'unknown'
        return dict(out, state='failing', reason='provider_did_not_accept_last_sample', sample_state=state)
    return dict(out, state='fresh', reason=None)


def systemctl(*args, timeout=15):
    return subprocess.run(['/usr/bin/systemctl', *args], stdin=subprocess.DEVNULL, capture_output=True, text=True,
                          timeout=timeout, env={'PATH': '/usr/bin:/bin', 'LANG': 'C'})


def unit_state(unit):
    p = systemctl('show', unit, '-p', 'ActiveState', '-p', 'Result', '--no-pager')
    values = dict(line.split('=', 1) for line in p.stdout.splitlines() if '=' in line)
    return {'active_state': values.get('ActiveState', 'unknown'), 'result': values.get('Result', 'unknown')}


def timer_active(timer):
    return systemctl('is-active', timer).stdout.strip() == 'active'


def memory_available():
    try:
        for line in Path('/proc/meminfo').read_text().splitlines():
            if line.startswith('MemAvailable:'):
                return int(line.split()[1]) * 1024
    except (OSError, ValueError):
        pass
    return None


class Host:
    """Real host effects; tests replace it."""
    evidence = staticmethod(read_evidence)
    unit = staticmethod(unit_state)
    timer = staticmethod(timer_active)
    memory = staticmethod(memory_available)
    clock = staticmethod(time.time)
    sleep = staticmethod(time.sleep)

    @staticmethod
    def reset_failed(unit):
        return systemctl('reset-failed', unit).returncode == 0

    @staticmethod
    def start(unit):
        return systemctl('start', '--no-block', unit).returncode == 0

    @staticmethod
    def token():
        return secrets.token_hex(16)


class Refused(ValueError):
    pass


class Ledger:
    def __init__(self, state=STATE, host=Host):
        self.state, self.host = Path(state), host

    # Storage: one JSON document, written atomically under an exclusive lock held for the whole request.
    def load(self):
        try:
            data = json.loads((self.state / 'ledger.json').read_text())
            if type(data) is dict and data.get('schema') == 1:
                return data
        except FileNotFoundError:
            pass
        return {'schema': 1, 'incidents': [], 'operations': [], 'plans': []}

    def save(self, data):
        data['incidents'] = data['incidents'][-MAX_INCIDENTS:]
        data['operations'] = data['operations'][-MAX_OPERATIONS:]
        tmp = self.state / ('.ledger-' + secrets.token_hex(8))
        with open(tmp, 'x') as h:
            os.chmod(tmp, 0o600)
            json.dump(data, h, sort_keys=True)
            h.flush(); os.fsync(h.fileno())
        os.replace(tmp, self.state / 'ledger.json')

    def run(self, fn):
        with open(self.state / 'lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            data = self.load()
            result = fn(data)
            self.save(data)
            return result

    # Incidents.
    @staticmethod
    def open_incident(data, name):
        return next((i for i in data['incidents'] if i['collector'] == name and i['state'] == 'open'), None)

    def observe_one(self, data, name, now):
        ev = self.host.evidence(name, now)
        incident = self.open_incident(data, name)
        if ev['state'] in ('stale', 'failing'):
            if incident:
                incident['detections'] += 1
                incident['last_detected_at'] = utc(now)
                incident['reason'] = ev['reason']
            else:
                incident = {'incident_id': self.host.token(), 'collector': name, 'state': 'open', 'opened_at': utc(now),
                            'last_detected_at': utc(now), 'detections': 1, 'reason': ev['reason'], 'operations': [],
                            'closed_at': None, 'closure': None}
                data['incidents'].append(incident)
        elif ev['state'] == 'fresh' and incident:
            ours = [o for o in data['operations'] if o['operation_id'] in incident['operations']]
            dispatched = [o for o in ours if o.get('dispatched_ts') and ev['observed_ts'] >= o['dispatched_ts']]
            uncertain = [o for o in ours if o['status'] in ('dispatching', 'outcome_unknown') and ev['observed_ts'] >= o['requested_ts']]
            closure = ('evidence_fresh_after_recovery_operation' if dispatched else
                       'evidence_fresh_attribution_unknown' if uncertain else 'evidence_fresh_by_natural_run')
            incident.update(state='recovered', closed_at=utc(now), closure=closure, closing_evidence_at=ev['observed_at'])
            for o in dispatched:
                if o['status'] in ('running_post_test_pending', 'not_recovered'):
                    o.update(status='recovered', settled_at=utc(now), evidence_after=public(ev))
            for o in uncertain:
                o.update(status='settled_evidence_fresh_attribution_unknown', settled_at=utc(now), evidence_after=public(ev))
        return ev

    def observe(self, data, now):
        return {name: self.observe_one(data, name, now) for name in COLLECTORS}

    # Operations.
    def attempts(self, data, name, now):
        recent = [o for o in data['operations'] if o.get('requested_ts', 0) > now - 86400]
        mine = [o for o in recent if o['collector'] == name]
        last = max((o['requested_ts'] for o in mine), default=None)
        return {'collector_24h': len(mine), 'total_24h': len(recent), 'last_requested_ts': last}

    def preconditions(self, data, name, now, ev):
        spec = COLLECTORS[name]
        if not spec['recoverable']:
            raise Refused('collector_observation_only')
        if ev['state'] == 'fresh':
            raise Refused('collector_evidence_fresh_no_recovery_needed')
        if ev['state'] == 'unknown':
            raise Refused('collector_evidence_unknown_' + ev['reason'])
        incident = self.open_incident(data, name)
        if incident is None:
            raise Refused('no_open_incident')
        ops = [o for o in data['operations'] if o['operation_id'] in incident['operations']]
        if any(o['status'] in ('outcome_unknown', 'dispatching', 'running_post_test_pending') for o in ops):
            raise Refused('uncertain_operation_blocks_new_attempt_reconcile_first')
        if ops:
            raise Refused('incident_attempt_already_used_owner_attention_required')
        a = self.attempts(data, name, now)
        if a['collector_24h'] >= PER_COLLECTOR_24H or a['total_24h'] >= TOTAL_24H:
            raise Refused('daily_attempt_limit_reached')
        if a['last_requested_ts'] and now - a['last_requested_ts'] < SPACING_SECONDS:
            raise Refused('minimum_spacing_not_elapsed')
        unit = self.host.unit(spec['unit'])
        if unit['active_state'] in ('active', 'activating', 'deactivating', 'reloading'):
            raise Refused('collector_run_in_progress')
        if not self.host.timer(spec['timer']):
            raise Refused('collector_timer_inactive_owner_decision')
        memory = self.host.memory()
        if memory is None or memory < MIN_MEMORY_BYTES:
            raise Refused('host_memory_below_floor')
        return incident, unit, a

    def plan(self, data, name, now):
        ev = self.observe_one(data, name, now)
        incident, unit, a = self.preconditions(data, name, now, ev)
        data['plans'] = [p for p in data['plans'] if p['expires_ts'] > now][-16:]
        operation_id = self.host.token()
        data['plans'].append({'operation_id': operation_id, 'collector': name, 'incident_id': incident['incident_id'],
                              'expires_ts': now + PLAN_SECONDS})
        spec = COLLECTORS[name]
        return {'operation_id': operation_id, 'collector': name, 'incident_id': incident['incident_id'],
                'expires_at': utc(now + PLAN_SECONDS),
                'preview': {'effect': 'start_the_collector_oneshot_unit_once_as_its_timer_does',
                            'unit': spec['unit'], 'reset_failed_first': unit['result'] not in ('success', 'unknown'),
                            'unit_state': unit, 'evidence': public(ev), 'stale_after_seconds': spec['stale_after'],
                            'post_test': f'producer_evidence_newer_than_dispatch_within_{POST_TEST_SECONDS}s_then_reconcile',
                            'rollback': 'not_applicable_the_run_only_refreshes_its_own_evidence_file',
                            'limits_after': {'collector_24h': a['collector_24h'] + 1, 'total_24h': a['total_24h'] + 1,
                                             'per_incident': 1},
                            'never': ['automatic_retry', 'other_units', 'timer_changes', 'device_effects']}}

    def apply(self, data, operation_id, now):
        done = next((o for o in data['operations'] if o['operation_id'] == operation_id), None)
        if done:
            return dict(public_op(done), replayed=True)
        plan = next((p for p in data['plans'] if p['operation_id'] == operation_id), None)
        if plan is None or plan['expires_ts'] <= now:
            raise Refused('plan_missing_or_expired')
        name = plan['collector']
        ev = self.observe_one(data, name, now)
        incident, unit, _ = self.preconditions(data, name, now, ev)
        if incident['incident_id'] != plan['incident_id']:
            raise Refused('incident_changed_since_plan')
        data['plans'].remove(plan)
        op = {'operation_id': operation_id, 'collector': name, 'incident_id': incident['incident_id'],
              'requested_ts': now, 'requested_at': utc(now), 'status': 'dispatching', 'dispatched_ts': None,
              'evidence_before': public(ev)}
        data['operations'].append(op)
        incident['operations'].append(operation_id)
        self.save(data)  # Durable intent before any effect: an interrupted run stays uncertain, never repeated.
        spec = COLLECTORS[name]
        if unit['result'] not in ('success', 'unknown'):
            self.host.reset_failed(spec['unit'])
        if not self.host.start(spec['unit']):
            op.update(status='start_refused_by_systemd', settled_at=utc(self.host.clock()))
            return public_op(op)
        op.update(status='running_post_test_pending', dispatched_ts=now, dispatched_at=utc(now))
        self.save(data)
        deadline = now + POST_TEST_SECONDS
        while True:
            self.host.sleep(1)
            t = self.host.clock()
            state = self.host.unit(spec['unit'])
            if state['active_state'] not in ('activating', 'active', 'deactivating') or t >= deadline:
                break
        self.settle(data, op, t, state)
        return public_op(op)

    def settle(self, data, op, now, state):
        ev = self.observe_one(data, op['collector'], now)
        op['unit_after'] = state
        if op['status'] == 'recovered':
            return op
        op['evidence_after'] = public(ev)
        if state['active_state'] in ('activating', 'active', 'deactivating'):
            op['status'] = 'running_post_test_pending'
        else:
            op.update(status='not_recovered', settled_at=utc(now), unit_result=state['result'],
                      next_step='owner_attention_required_no_further_attempt_for_this_incident')
        return op

    def reconcile(self, data, operation_id, now):
        op = next((o for o in data['operations'] if o['operation_id'] == operation_id), None)
        if op is None:
            raise Refused('operation_unknown')
        if op['status'] == 'dispatching':
            op['status'] = 'outcome_unknown'  # Intent recorded, outcome not: never dispatched again.
        if op['status'] in ('running_post_test_pending', 'outcome_unknown'):
            self.observe_one(data, op['collector'], now)  # Fresh evidence settles the operation and closes the incident.
        if op['status'] == 'running_post_test_pending':
            state = self.host.unit(COLLECTORS[op['collector']]['unit'])
            if state['active_state'] not in ('activating', 'active', 'deactivating'):
                self.settle(data, op, now, state)
        return dict(public_op(op), reconciled_at=utc(now), automatic_retry=False)

    def status(self, data, now):
        evidence = self.observe(data, now)
        for op in data['operations']:
            if op['status'] == 'dispatching' and now - op['requested_ts'] > 120:
                op['status'] = 'outcome_unknown'
        collectors = []
        for name, spec in COLLECTORS.items():
            incident = self.open_incident(data, name)
            collectors.append({'collector': name, 'evidence': public(evidence[name]), 'stale_after_seconds': spec['stale_after'],
                               'cadence_seconds': spec['cadence_seconds'], 'recoverable': spec['recoverable'],
                               'not_recoverable_reason': spec.get('not_recoverable_reason'), 'consumers': spec['consumers'],
                               'unit': self.host.unit(spec['unit']), 'timer_active': self.host.timer(spec['timer']),
                               'open_incident_id': incident['incident_id'] if incident else None,
                               'attempts': {k: v for k, v in self.attempts(data, name, now).items() if k != 'last_requested_ts'}})
        return {'state': 'observed', 'observed_at': utc(now), 'collectors': collectors,
                'incidents': [dict(i) for i in data['incidents'][-20:]][::-1],
                'operations': [public_op(o) for o in data['operations'][-20:]][::-1],
                'policy': {'plan_validity_seconds': PLAN_SECONDS, 'attempts_per_incident': 1,
                           'per_collector_24h': PER_COLLECTOR_24H, 'total_24h': TOTAL_24H,
                           'spacing_seconds': SPACING_SECONDS, 'post_test_seconds': POST_TEST_SECONDS,
                           'memory_floor_bytes': MIN_MEMORY_BYTES, 'automatic_retry': False,
                           'uncertain_operation': 'blocks_new_attempts_until_fresh_evidence'}}

    def handle(self, args):
        if type(args) is not dict or args.get('host') != 'raspberry' or args.get('step') not in STEPS:
            raise Refused('collector_recovery_parameters_refused')
        step = args['step']
        allowed = {'status': {'host', 'step'}, 'plan': {'host', 'step', 'collector'},
                   'apply': {'host', 'step', 'operation_id'}, 'reconcile': {'host', 'step', 'operation_id'}}[step]
        if set(args) != allowed:
            raise Refused('collector_recovery_parameters_refused')
        if 'collector' in args and args['collector'] not in COLLECTORS:
            raise Refused('collector_not_in_catalogue')
        if 'operation_id' in args and (type(args['operation_id']) is not str or not OPERATION.fullmatch(args['operation_id'])):
            raise Refused('collector_recovery_parameters_refused')
        now = self.host.clock()
        return self.run({'status': lambda d: self.status(d, now),
                         'plan': lambda d: self.plan(d, args.get('collector'), now),
                         'apply': lambda d: self.apply(d, args.get('operation_id'), now),
                         'reconcile': lambda d: self.reconcile(d, args.get('operation_id'), now)}[step])


def public(ev):
    return {k: v for k, v in ev.items() if k != 'observed_ts'}


def public_op(op):
    return {k: v for k, v in op.items() if not k.endswith('_ts')}


def serve():
    connection = socket.socket(fileno=os.dup(0))
    connection.settimeout(10)
    payload = bytearray()
    while b'\n' not in payload:
        part = connection.recv(4096)
        if not part or len(payload) > 8192:
            return
        payload.extend(part)
    try:
        request = json.loads(payload)
        if type(request) is not dict or set(request) != {'name', 'arguments'} or request['name'] != TOOL:
            raise Refused('collector_recovery_parameters_refused')
        response = {'ok': True, 'result': Ledger().handle(request['arguments'])}
    except Refused as error:
        response = {'ok': False, 'error': str(error)}
    except Exception:
        response = {'ok': False, 'error': 'collector_recovery_unavailable'}
    connection.sendall((json.dumps(response) + '\n').encode())


def observe_main():
    ledger = Ledger()
    now = Host.clock()
    summary = ledger.run(lambda d: {n: e['state'] for n, e in ledger.observe(d, now).items()})
    print(json.dumps({'observed_at': utc(now), 'collectors': summary}), flush=True)


if __name__ == '__main__':
    observe_main() if sys.argv[1:] == ['--observe'] else serve()
