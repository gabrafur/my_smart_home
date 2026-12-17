import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {makeInfrastructureRoute} from './infrastructure-observation.mjs';
import {recorderRepackFunctionSource} from './recorder-dry-run.mjs';

const now = Date.parse('2026-01-01T08:30:00Z');
const first = '2026-01-01T04:01:38.000Z';
const second = '2026-01-01T06:05:26.000Z';
const end = '2026-01-01T07:00:00.000Z';

function request(name, args) {
  return {jsonrpc: '2.0', id: 10, method: 'tools/call', params: {name, arguments: {host: 'raspberry', ...args}}};
}

function fixture() {
  const calls = [];
  const prior = async q => {
    const {name, arguments: args} = q.params;
    calls.push([name, args]);
    if (name === 'log_summary') {
      assert.equal(args.offset, 0);
      return {result: {structuredContent: {observed_at: end, data: {
        events: [{category: 'timeout', first_seen: second, last_seen: second, occurrences: 2, message: 'PRIVATE_PAYLOAD'}],
        total_groups: 12, unclassified_lines: 3, truncated: true,
      }}}};
    }
    return {result: {structuredContent: {collection_error: 'unavailable'}}};
  };
  const diagnose = async (view, args) => {
    calls.push([view, args]);
    if (view === 'expected_flows') return {state: 'observed', sha256: 'a'.repeat(64)};
    if (view === 'host') return {state: 'observed', clock_stable: false, evicted_event_records: 3, items: [],
      recorder: {state: 'observed', items: [first, second], window_start: '2026-01-01T00:00:00.000Z', window_end: end}};
    return {state: 'partial', items: [{at: second, count: 1, private: 'PRIVATE_PAYLOAD'}]};
  };
  const eventReceipt = async batch => {
    calls.push(['exact_batch', batch]);
    return {state: 'observed', batch_membership_verified: true, dispatch_state: 'webhook_accepted'};
  };
  return {route: makeInfrastructureRoute(prior, () => {}, {diagnose, eventReceipt, clock: () => now}), calls};
}

test('timeline keeps both Recorder starts, bounds sources and withholds private log data', async () => {
  const {route} = fixture();
  const reply = await route(request('incident_timeline_read', {window_end: end, window_minutes: 240}));
  const timeline = reply.result.structuredContent;
  assert.deepEqual(timeline.events.filter(row => row.source === 'home_assistant_recorder').map(row => row.at), [first, second]);
  assert.equal(timeline.cause_inferred, false);
  assert.equal(timeline.sources.nodered_log_summary.undisplayed_groups, 11);
  assert.equal(timeline.sources.host_observer.clock_stable, false);
  assert.doesNotMatch(JSON.stringify(reply), /PRIVATE_PAYLOAD/);
});

test('out-of-range requests fail before accessing sources, and missing runtime is incomparable', async () => {
  const {route, calls} = fixture();
  const bad = await route(request('incident_timeline_read', {window_end: end, window_minutes: 300}));
  assert.equal(bad.error.code, -32602);
  assert.equal(calls.length, 0);
  const compare = await route(request('infrastructure_read', {view: 'nodered_comparison'}));
  assert.equal(compare.result.structuredContent.state, 'not_comparable');
  assert.equal(compare.result.structuredContent.reason, 'loaded_revision_unavailable');
});

test('simulation uses the canonical gate with synthetic fixtures and no backend calls', async () => {
  const representative = JSON.parse(fs.readFileSync(new URL('../../../nodered/flows.json', import.meta.url)))
    .find(node => node.id === 'recorder_retention_repack_evaluate');
  assert.equal(recorderRepackFunctionSource(), representative.func);
  const {route, calls} = fixture();
  for (const [scenario, expected] of [
    ['queue_ready', true], ['queue_pending', false], ['below_threshold', false], ['metrics_missing', false],
  ]) {
    const response = await route(request('infrastructure_read', {view: 'nodered_simulation', scenario}));
    const result = response.result.structuredContent;
    assert.equal(result.state, 'simulated');
    assert.equal(result.would_dispatch, expected);
    assert.equal(result.dispatched, false);
    assert.equal(result.live_execution_proven, false);
  }
  assert.equal(calls.length, 0);
});

test('location reserve keeps the independent Node-RED decision if the HA projection fails', async () => {
  const calls = [];
  const persisted = {evidence: 'nodered_persistent_context', selected_source: 'icloud', decided_at: end};
  const route = makeInfrastructureRoute(async () => ({result: {tools: []}}), () => {}, {
    clock: () => now,
    diagnose: async view => {
      assert.equal(view, 'location_decision_records');
      calls.push(view);
      return {state: 'partial', roles: {resident_primary: persisted}};
    },
    locationEvidence: async () => {calls.push('ha'); throw new Error('private evidence');},
  });
  const listed = await route({method: 'tools/list'});
  assert.ok(listed.result.tools.find(tool => tool.name === 'infrastructure_read')
    .inputSchema.properties.view.enum.includes('location_reserve'));
  const bad = await route(request('infrastructure_read', {view: 'location_reserve', scenario: 'queue_ready'}));
  assert.equal(bad.error.code, -32602);
  assert.deepEqual(calls, []);
  const reply = await route(request('infrastructure_read', {view: 'location_reserve'}));
  const result = reply.result.structuredContent;
  assert.equal(result.state, 'partial');
  assert.equal(result.roles.resident_primary.sources.icloud.eligibility, 'unknown');
  assert.equal(result.roles.resident_primary.decision.evidence, 'unknown');
  assert.deepEqual(result.roles.resident_primary.last_persisted_decision, persisted);
  assert.doesNotMatch(JSON.stringify(reply), /private evidence/);
});

test('receipt distinguishes webhook acceptance from assistant processing and result', async () => {
  const {route, calls} = fixture();
  const bad = await route(request('events_delivery_receipt_read', {batch_id: 'private input'}));
  assert.equal(bad.error.code, -32602);
  assert.deepEqual(calls, []);
  const batch = 'a'.repeat(64);
  const reply = await route(request('events_delivery_receipt_read', {batch_id: batch}));
  assert.deepEqual(calls, [['exact_batch', batch]]);
  assert.equal(reply.result.structuredContent.dispatch_state, 'webhook_accepted');
  assert.equal(reply.result.structuredContent.assistant_processing, 'unknown');
  assert.equal(reply.result.structuredContent.assistant_final_result, 'unknown');
});

function throttlingRow(mask = '0x0', measured_at = new Date(now - 30000).toISOString()) {
  return {entity_id: 'sensor.raspberry_pi_throttled_hex', state: mask, available: true,
    measured_at, age_basis: 'producer_collected_at', attributes: {throttling_status: 'ok'},
    last_observation: {value: mask, measured_at}};
}

function hardwareClock(measured_at) {
  return {measured_at, age_basis: 'producer_collected_at', attributes: {reading_status: 'ok'}};
}

function statusFixture(overrides = {}, pauses = []) {
  const calls = [];
  const at = '2026-01-01T08:29:50.000Z';
  const sensors = ['temperature', 'cpu', 'load', 'memory', 'swap', 'storage', 'hardware'].flatMap(m => ['warning', 'critical']
    .map(s => ({entity_id: `binary_sensor.raspberry_pi_${m}_${s}`, state: m === 'swap' && s === 'warning' ? 'on' : 'off', available: true,
      ...(m === 'hardware' ? hardwareClock(at) : {attributes: {}})})));
  const replies = {
    service_health: {observed_at: at, data: [{service: 'homeassistant', state: 'running', health: 'healthy'},
      {service: 'nodered', state: 'running', health: 'healthy'}, {service: 'mosquitto', state: 'running', health: 'not_configured'}]},
    host_diagnostics: {evidence: {temperature: {data: {celsius: 61}}, memory: {data: {MemAvailable: 2, MemTotal: 8, SwapFree: 0, SwapTotal: 2}},
      throttling: {collection_error: 'device_unavailable_to_unprivileged_private_devices_broker', data: null}}},
    ha_states_read: {state: 'observed', observed_at: at, entities: [...sensors, throttlingRow()]},
    backup_results: {data: {
      git: {status: 'success', reason: 'none', evidence: {source: 'git_backup.result', observed_at: '2026-01-01T04:00:10Z', state: 'unknown',
        freshness: {policy: 'producer_cadence_v1', max_age_seconds: 93600}}},
      offsite: {status: 'success', evidence: {source: 'offsite.stage_result', observed_at: '2025-12-30T04:02:29Z', state: 'stale'},
        restoration: {evidence: {observed_at: '2025-12-28T02:39:24Z'}}}}},
    events_status: {observed_at: at, subscription_lease: {state: 'active', expires_at: new Date(now + 86400000).toISOString()},
      latest_delivery_receipt: {dispatch_state: 'webhook_accepted', intent_at: at}, dispatch_states: {uncertain: 5},
      client_execution_policy: {standing_grant: {active: true}}},
    zigbee_devices_read: {state: 'observed', total: 2, window_end: at, items: [{device: 'sala', availability: 'online'},
      {device: 'quarto', availability: 'online'}]},
    ...Object.fromEntries(Object.entries(overrides).filter(([key]) => !['diagnose', 'recover'].includes(key))),
  };
  const prior = async q => {
    const {name, arguments: args} = q.params;
    calls.push([name, args]);
    const value = typeof replies[name] === 'function' ? replies[name]() : replies[name];
    if (typeof value === 'string') return {result: {isError: true, content: [{type: 'text', text: value}]}};
    return value ? {result: {structuredContent: value}} : {result: {isError: true, structuredContent: {state: 'unknown'}}};
  };
  const diagnose = async view => overrides.diagnose?.(view) ?? {};
  const recover = overrides.recover ?? (async () => ({ok: true, result: {state: 'observed', observed_at: new Date(now).toISOString(),
    collectors: [{collector: 'router', evidence: {state: 'fresh'}}], incidents: [], operations: []}}));
  const route = makeInfrastructureRoute(prior, () => {}, {diagnose, eventReceipt: async () => ({}), clock: () => now,
    pause: async ms => { pauses.push(ms); }, recover});
  return {route, calls};
}

test('household status composes existing tools per component without local host thresholds', async () => {
  const {route, calls} = statusFixture();
  const reply = await route(request('household_status_read', {}));
  const status = reply.result.structuredContent;
  const by = Object.fromEntries(status.components.map(c => [c.component, c]));
  assert.deepEqual(calls.map(([name]) => name),
    ['service_health', 'host_diagnostics', 'ha_states_read', 'ha_states_read', 'ha_states_read', 'ha_states_read',
      'backup_results', 'events_status', 'zigbee_devices_read']);
  assert.equal(calls[2][1].entity_ids.length, 24);
  assert.equal(calls[4][1].entity_id, 'sensor.raspberry_pi_board_fan_status');
  assert.deepEqual(calls[5][1], {host: 'raspberry', entity_id: 'sensor.raspberry_pi_memory_pressure'});
  assert.equal(by.host.state, 'attention');
  assert.deepEqual(by.host.reasons, ['swap_warning']);
  assert.equal(by.host.facts.memory_pressure.state, 'unknown');
  assert.equal(by.host.facts.throttling_source, 'home_assistant_raspberry_pi_metrics');
  assert.equal(by.host.facts.throttled_hex, '0x0');
  assert.deepEqual([by.homeassistant.state, by.homeassistant.certainty], ['ok', 'high']);
  assert.deepEqual([by.mosquitto.state, by.mosquitto.certainty], ['ok', 'medium']);
  assert.deepEqual(by.nodered.dependencies, ['host', 'homeassistant', 'mosquitto']);
  assert.equal(by.git_backup.state, 'ok');
  assert.equal(by.git_backup.freshness.policy, 'producer_cadence_v1');
  assert.deepEqual([by.offsite_backup.state, by.offsite_backup.reasons[1]], ['attention', 'older_than_producer_cadence']);
  assert.equal(by.offsite_backup.last_restore_test_at, '2025-12-28T02:39:24Z');
  assert.equal(by.assistant_events.state, 'ok');
  assert.equal(by.assistant_events.assistant_execution_proven, false);
  assert.deepEqual([by.zigbee.state, by.zigbee.devices.online], ['ok', 2]);
  assert.equal(status.overall, 'attention');
  assert.equal(status.cause_inferred, false);
  assert.equal(by.host.certainty, 'high');
});

test('board fan separates expected idle, pending confirmation, validated failure and stale samples', async () => {
  const at = seconds => new Date(now - seconds * 1000).toISOString();
  async function readFan(state, extra = {}) {
    const attributes = {coverage: 'complete', freshness: 'fresh', collected_at: at(24), boot_at: at(700), max_age_seconds: 150,
      rpm: 0, cooling_state: 0, pwm_enable: 1, pwm_raw: 0, ...extra};
    const {route} = statusFixture({ha_states_read: {state: 'observed', entities: [
      {entity_id: 'sensor.raspberry_pi_board_fan_status', state, attributes}]} });
    const {result} = await route(request('household_status_read', {}));
    return result.structuredContent.components.find(item => item.component === 'board_fan');
  }
  const idle = await readFan('idle');
  assert.deepEqual([idle.state, idle.facts.rpm, idle.age_seconds], ['ok', 0, 24]);
  const pending = await readFan('no_rpm_with_demand', {pwm_raw: 125, cooling_state: 2});
  assert.equal(pending.state, 'unknown');
  const fault = await readFan('sustained_no_rpm_with_demand', {pwm_raw: 125, cooling_state: 2,
    valid_samples: 3, demand_without_rpm_seconds: 120});
  assert.deepEqual([fault.state, fault.facts.valid_samples, fault.facts.demand_without_rpm_seconds], ['attention', 3, 120]);
  const stale = await readFan('spinning', {collected_at: at(151), rpm: 5000});
  assert.deepEqual([stale.state, stale.facts.rpm, stale.reasons[0]], ['unknown', null, 'fan_sample_stale']);
  const limited = await readFan('spinning', {rpm: 5000, coverage: 'partial'});
  assert.deepEqual([limited.state, limited.facts.rpm], ['unknown', 5000]);
  const idleAfterFault = await readFan('idle', {recovery_pending: true});
  assert.deepEqual([idleAfterFault.state, idleAfterFault.reasons[0]], ['attention', 'fan_recovery_unconfirmed']);
});

test('Tuya reports its aggregate clock and bounded coverage without claiming fleet outage or recovery', async () => {
  const stamp = seconds => new Date(now - seconds * 1000).toISOString();
  const row = {entity_id: 'binary_sensor.tuya_devices', state: 'off', available: true,
    measured_at: stamp(9), last_changed: stamp(150), attributes: {checked_at: stamp(10),
      monitored_device_count: 7, offline_device_count: 2, confirmed_offline_device_count: 1,
      failure_confirmation_s: 30, recovery_confirmation_s: 60, offline_devices: ['private device']}};
  async function tuya(entity, phase = 'offline', phaseClock = entity.attributes.checked_at) {
    const phaseEntity = {entity_id: 'sensor.tuya_devices_state', state: phase, available: true,
      attributes: {checked_at: phaseClock}};
    const {route, calls} = statusFixture({ha_states_read: {state: 'observed', entities: [entity, phaseEntity]}});
    const {result} = await route(request('household_status_read', {}));
    assert.ok(calls.find(([name]) => name === 'ha_states_read')[1].entity_ids.includes(row.entity_id));
    return result.structuredContent.components.find(c => c.component === 'tuya');
  }
  const confirmed = await tuya(row);
  assert.equal(confirmed.state, 'attention');
  assert.equal(confirmed.facts.aggregate_off_age_seconds, 150);
  assert.equal(confirmed.age_seconds, 10);
  assert.equal(confirmed.facts.monitored_device_count, 7);
  assert.equal(confirmed.facts.confirmed_offline_device_count, 1);
  assert.ok(!JSON.stringify(confirmed).includes('private device'));
  const checking = await tuya({...row, attributes: {checked_at: stamp(10)}}, 'checking');
  assert.equal(checking.state, 'unknown');
  assert.equal(checking.facts.confirmed_offline_device_count, null);
  assert.ok(checking.reasons.includes('tuya_collection_or_confirmation_pending'));
  const retained = await tuya({...row, state: 'on', attributes: {...row.attributes,
    offline_device_count: 0, confirmed_offline_device_count: 0, checked_at: stamp(86400)}}, 'online');
  assert.equal(retained.state, 'unknown');
  assert.equal(retained.facts.aggregate_off_since, null);
  assert.equal(retained.age_seconds, 86400);
  const diverged = await tuya(row, 'offline', stamp(40));
  assert.equal(diverged.state, 'unknown');
  assert.equal(diverged.facts.phase, null);
});

test('host pressure distinguishes retained pressure from a spike and missing coverage', async () => {
  const stamp = seconds => new Date(now - seconds * 1000).toISOString();
  const row = (suffix, state, more = {}) => ({entity_id: `sensor.raspberry_pi_${suffix}`, state, unit: '%',
    available: true, measured_at: stamp(10), ...more});
  const threshold = (metric, state, unitLimit) => ({entity_id: `binary_sensor.raspberry_pi_${metric}_warning`,
    state, available: true, attributes: {threshold: unitLimit}});
  const transition = (seconds, value, state = 'observed') => ({at: stamp(seconds), value, state});
  const series = {
    cpu_usage: [transition(1800, 22), transition(750, 99), transition(710, 35)],
    memory_usage: [transition(1800, 60), transition(750, 83), transition(710, 86)],
    swap_usage: [transition(1800, 0), transition(750, null, 'unavailable'), transition(710, 72)],
  };
  const prior = async q => {
    const {name, arguments: args} = q.params;
    if (name === 'ha_states_read') return {result: {structuredContent: {entities: [row('cpu_usage', '35'),
      row('memory_usage', '86'), row('swap_usage', null, {available: false}), threshold('cpu', 'off', '>= 85 % for 10 min'),
      threshold('memory', 'on', '>= 80 % for 10 min'), threshold('swap', 'off', '>= 25 % for 10 min')]}}};
    assert.equal(name, 'ha_history_read');
    assert.equal(args.window_minutes, 30);
    assert.ok(!args.entity_id.includes('storage'));
    const transitions = series[args.entity_id.replace('sensor.raspberry_pi_', '')];
    return {result: {structuredContent: {window_start: stamp(1800), window_end: args.window_end, transitions,
      total: transitions.length, next_offset: null, interval_coverage: {coverage_complete: true}}}};
  };
  const route = makeInfrastructureRoute(prior, () => {}, {clock: () => now});
  const {result} = await route(request('infrastructure_read', {view: 'host_pressure'}));
  const [cpu, ram, swap] = result.structuredContent.metrics;
  assert.deepEqual([cpu.window.observed_peak_percent, cpu.warning.recorded_above_seconds,
    cpu.warning.longest_recorded_above_seconds, cpu.warning.producer_state], [99, null, 40, 'off']);
  assert.deepEqual([ram.warning.recorded_above_seconds, ram.warning.distance_to_limit_percentage_points, ram.warning.producer_state], [750, -6, 'on']);
  assert.deepEqual([swap.value, swap.window.coverage, swap.window.net_change_percentage_points, swap.warning.recorded_above_seconds],
    [null, 'partial', null, null]);
  assert.equal(swap.window.sample_cadence_proven, false);
});

test('host and host_pressure retain canonical window evidence with original clocks and fractional PSI', async () => {
  const nativeAt = '2026-01-01T08:29:24.123456Z'; // PRIVACY_TEST_FIXTURE: microsecond clock, not a coordinate
  const reportedAt = '2026-01-01T08:29:59.000Z';
  const id = 'sensor.raspberry_pi_memory_pressure';
  const observer = {state: 'observed', samples: [{metrics: {oom_kill_count: 9}}]};
  const attrs = {reason: 'none', collected_at: nativeAt, sample_count: 11, window_seconds: 600.95,
    psi_some_percent: 0.0007, psi_full_percent: 0.0001, swap_in_kib_s: 0.31, swap_out_kib_s: 0,
    oom_kills_window: 0, severity: 'normal', low_memory_mib: 1536, low_memory_percent: 20,
    unrelated: 'private evidence'};
  let exact = {state: 'observed', observed_at: now / 1000, entities: [
    {entity_id: id, available: true, state: 'observed', reported_at: reportedAt, attributes: attrs}]};
  const prior = async q => {
    const {name, arguments: args} = q.params;
    if (name === 'ha_history_read') return {result: {structuredContent: {state: 'partial'}}};
    assert.equal(name, 'ha_states_read');
    if (args.entity_id === id) return {result: {structuredContent: exact}};
    assert.ok(!args.entity_ids.includes(id));
    return {result: {structuredContent: {entities: [{entity_id: 'sensor.raspberry_pi_swap_usage', state: '36.8',
      available: true, unit: '%', measured_at: reportedAt}, {entity_id: 'binary_sensor.raspberry_pi_swap_warning',
      state: 'on', available: true, attributes: {threshold: '>= 25 % for 10 min'}}]}}};
  };
  const route = makeInfrastructureRoute(prior, () => {}, {clock: () => now, diagnose: async () => observer});
  const get = async view => (await route(request('infrastructure_read', {view}))).result.structuredContent;
  const native = await get('host');
  const dedicated = await get('host_pressure');
  assert.deepEqual(native.samples, observer.samples);
  assert.deepEqual(native.memory_pressure, dedicated.memory_pressure);
  const monitor = native.memory_pressure;
  assert.deepEqual([monitor.state, monitor.severity, monitor.observed_at, monitor.reported_at, monitor.window_seconds,
    monitor.psi_some_percent, monitor.psi_full_percent, monitor.swap_out_kib_s, monitor.oom_kills_window],
  ['observed', 'normal', nativeAt, reportedAt, 600.95, 0.0007, 0.0001, 0, 0]);
  assert.doesNotMatch(JSON.stringify(monitor), /private evidence/);
  const swap = dedicated.metrics.find(metric => metric.metric === 'swap');
  assert.deepEqual([swap.value, swap.interpretation, swap.warning, swap.critical], [36.8, 'swap_occupancy_informational', null, null]);

  exact.entities[0] = {...exact.entities[0], state: 'measuring', attributes: {collected_at: nativeAt, sample_count: 1}};
  const measuring = (await get('host')).memory_pressure;
  assert.deepEqual([measuring.state, measuring.severity, measuring.psi_some_percent, measuring.sample_count], ['measuring', null, null, 1]);
  exact.entities[0] = {...exact.entities[0], attributes: {...attrs, collected_at: new Date(now + 1000).toISOString()}};
  const invalid = (await get('host')).memory_pressure;
  assert.deepEqual([invalid.state, invalid.reason, invalid.psi_some_percent], ['unknown', 'producer_sample_time_unconfirmed', null]);
  exact = {state: 'refused', reason: 'entity_not_registered'};
  const old = await get('host');
  assert.deepEqual([old.state, old.samples, old.memory_pressure.state], ['observed', observer.samples, 'unknown']);
  assert.equal((await get('host_pressure')).metrics.find(metric => metric.metric === 'swap').warning.limit_percent, 25);
});

test('household status reports the producer pressure rule rather than mistaking swap occupancy for an incident', async () => {
  const at = new Date(now - 12000).toISOString();
  const sensors = ['temperature', 'cpu', 'load', 'memory', 'swap', 'storage', 'hardware'].flatMap(metric =>
    ['warning', 'critical'].map(severity => ({entity_id: `binary_sensor.raspberry_pi_${metric}_${severity}`,
      state: metric === 'swap' && severity === 'warning' ? 'on' : 'off', available: true,
      ...(metric === 'hardware' ? hardwareClock(at)
        : {attributes: metric === 'swap' ? {threshold: '>= 25 % for 10 min'} : {}})})));
  async function hostFor(state, attrs) {
    const {route} = statusFixture({ha_states_read: {state: 'observed', observed_at: now / 1000, entities: [...sensors,
      throttlingRow(),
      {entity_id: 'sensor.raspberry_pi_memory_pressure', state, available: true, attributes: {collected_at: at, ...attrs}}]}});
    const res = (await route(request('household_status_read', {}))).result.structuredContent;
    return res.components.find(item => item.component === 'host');
  }
  const host = await hostFor('observed', {reason: 'low_memory_with_sustained_psi', severity: 'warning'});
  assert.deepEqual([host.state, host.reasons, host.facts.memory_pressure.severity, host.facts.memory_pressure.observed_at],
    ['attention', ['memory_pressure_warning'], 'warning', at]);
  const measuring = await hostFor('measuring', {reason: 'window_warming_up', severity: null});
  assert.deepEqual([measuring.state, measuring.reasons, measuring.facts.memory_pressure.severity],
    ['unknown', ['memory_pressure_coverage_incomplete'], null]);
  const normal = await hostFor('observed', {reason: 'pressure_not_corroborated', severity: 'normal'});
  assert.deepEqual([normal.state, normal.reasons], ['ok', ['no_home_assistant_host_warning']]);
});

test('household status says throttling is not observable when Home Assistant has no throttled bits', async () => {
  const observed = now / 1000 - 30;
  const {route} = statusFixture({ha_states_read: {state: 'observed', observed_at: observed, entities: [
    ...['temperature', 'cpu', 'load', 'memory', 'swap', 'storage', 'hardware'].flatMap(m => ['warning', 'critical']
      .map(s => ({entity_id: `binary_sensor.raspberry_pi_${m}_${s}`, state: 'off', available: true}))),
    {entity_id: 'sensor.raspberry_pi_throttled_hex', state: 'not_supported', available: true}]}});
  const host = (await route(request('household_status_read', {}))).result.structuredContent.components[0];
  assert.deepEqual([host.state, host.certainty], ['unknown', 'medium']);
  assert.deepEqual(host.reasons, ['throttling_not_observable']);
  assert.equal(host.facts.throttling_source, 'unavailable');
  assert.equal(host.age_seconds, 30);
  assert.equal(host.observed_at, new Date(observed * 1000).toISOString());
});

test('stale flags stay historical even while CPU temperature and the HA response are fresh', async () => {
  const historicalAt = new Date(now - 11 * 3600000).toISOString();
  const temperatureAt = new Date(now - 7000).toISOString();
  const sensors = ['temperature', 'cpu', 'load', 'memory', 'swap', 'storage', 'hardware'].flatMap(metric =>
    ['warning', 'critical'].map(severity => ({entity_id: `binary_sensor.raspberry_pi_${metric}_${severity}`,
      state: 'off', available: true, ...(metric === 'hardware' ? hardwareClock(historicalAt) : {})})));
  async function hostFor(hex, criticalState, temperatureWarning = false) {
    const {route} = statusFixture({ha_states_read: {state: 'observed', observed_at: now / 1000,
      entities: [...sensors.map(row => ({...row,
        state: row.entity_id.endsWith('hardware_critical') ? criticalState
          : row.entity_id.endsWith('temperature_warning') && temperatureWarning ? 'on' : 'off'})), hex]},
    host_diagnostics: {evidence: {temperature: {data: {celsius: 60.6}, observed_at: temperatureAt},
      throttling: {source: 'vcgencmd.get_throttled', data: null, collection_error: 'unavailable_or_invalid'}}}});
    return (await route(request('household_status_read', {}))).result.structuredContent.components[0];
  }
  for (const hex of [
    throttlingRow('0x80000', historicalAt),
    {...throttlingRow('0x80000', historicalAt), state: 'unknown', available: false, measured_at: null,
      age_basis: 'producer_sample_time_unconfirmed', attributes: {throttling_status: 'host_status_stale'}},
    {...throttlingRow('0x80000', historicalAt), measured_at: new Date(now - 5000).toISOString(),
      age_basis: 'home_assistant_last_report'},
  ]) {
    for (const hardwareState of ['off', 'on']) {
      const host = await hostFor(hex, hardwareState);
      assert.deepEqual([host.state, host.reasons], ['unknown', ['throttling_not_observable']]);
      assert.deepEqual([host.facts.throttled_hex, host.facts.throttling_active_flags, host.facts.throttling_active_cause],
        [null, null, null]);
      assert.deepEqual([host.facts.throttling_last_observed_hex, host.facts.throttling_historical_flags,
        host.facts.throttling_observed_at, host.facts.throttling_age_seconds], ['0x80000', 8, historicalAt, 39600]);
      assert.deepEqual([host.facts.temperature_celsius, host.facts.temperature_observed_at,
        host.facts.temperature_age_seconds], [60.6, temperatureAt, 7]);
    }
  }
  const concurrentWarning = await hostFor(throttlingRow('0x80000', historicalAt), 'off', true);
  assert.deepEqual([concurrentWarning.state, concurrentWarning.reasons],
    ['attention', ['temperature_warning', 'throttling_not_observable']]);
});

test('fresh firmware flags are decoded separately from sticky history and keep the HA alert route', async () => {
  const collectedAt = new Date(now - 30000).toISOString();
  const sensors = ['temperature', 'cpu', 'load', 'memory', 'swap', 'storage', 'hardware'].flatMap(metric =>
    ['warning', 'critical'].map(severity => ({entity_id: `binary_sensor.raspberry_pi_${metric}_${severity}`,
      state: 'off', available: true, ...(metric === 'hardware' ? hardwareClock(collectedAt) : {})})));
  const cases = [
    ['0x80008', 'thermal', 8, 8],
    ['0x8', 'thermal', 8, 0], ['0x1', 'undervoltage', 1, 0], ['0x90009', 'thermal_and_undervoltage', 9, 9],
    ['0x4', 'undetermined', 4, 0], ['0x80000', 'none', 0, 8], ['0x10000', 'none', 0, 1],
  ];
  for (const [hex, cause, active, history] of cases) {
    const {route} = statusFixture({ha_states_read: {state: 'observed', observed_at: now / 1000,
      entities: [...sensors.map(row => ({...row,
        state: row.entity_id.endsWith('hardware_critical') && active ? 'on' : 'off'})), throttlingRow(hex, collectedAt)]}});
    const host = (await route(request('household_status_read', {}))).result.structuredContent.components[0];
    assert.deepEqual([host.facts.throttled_hex, host.facts.throttling_active_cause,
      host.facts.throttling_active_flags, host.facts.throttling_historical_flags], [hex, cause, active, history]);
    assert.equal(host.state, active ? 'critical' : 'ok');
  }
});

test('direct firmware diagnostics require a valid independent source clock', async () => {
  const historicalAt = new Date(now - 11 * 3600000).toISOString();
  const firmwareAt = new Date(now - 2000).toISOString();
  async function hostFor(observed_at) {
    const {route} = statusFixture({ha_states_read: {state: 'observed', observed_at: now / 1000,
      entities: [throttlingRow('0x10000', historicalAt)]},
    host_diagnostics: {evidence: {throttling: {source: 'vcgencmd.get_throttled', observed_at, state: 'unknown',
      data: {raw_mask: 0x90009}}}}});
    return (await route(request('household_status_read', {}))).result.structuredContent.components[0];
  }
  const current = await hostFor(firmwareAt);
  assert.deepEqual([current.facts.throttling_source, current.facts.throttling_observed_at,
    current.facts.throttling_active_cause, current.facts.throttled_hex],
  ['host_diagnostics_vcgencmd', firmwareAt, 'thermal_and_undervoltage', '0x90009']);
  for (const at of [undefined, new Date(now + 1000).toISOString(), new Date(now - 121000).toISOString()]) {
    const host = await hostFor(at);
    assert.deepEqual([host.state, host.facts.throttling_active_cause, host.facts.throttling_historical_flags],
      ['unknown', null, 1]);
  }
});

test('canonical incomplete host coverage cannot be summarized as ok', async () => {
  const sensors = ['temperature', 'cpu', 'load', 'memory', 'swap', 'storage', 'hardware'].flatMap(m => ['warning', 'critical']
    .map(s => ({entity_id: `binary_sensor.raspberry_pi_${m}_${s}`, state: 'off', available: true})));
  const {route} = statusFixture({ha_states_read: {state: 'observed', entities: [...sensors,
    throttlingRow(),
    {entity_id: 'sensor.raspberry_pi_health', state: 'incomplete', available: true,
      attributes: {classification_reason: 'partial_metrics', missing_sources: ['pmic:stale']}}]}});
  const host = (await route(request('household_status_read', {}))).result.structuredContent.components[0];
  assert.equal(host.state, 'unknown');
  assert.deepEqual(host.facts.missing_sources, ['pmic:stale']);
});

test('household status reads a busy source once more and names a source that stays unreadable', async () => {
  // Eva test EVA-MCP-20261203-B: a parallel operation_status held the broker and host_diagnostics was lost silently.
  const base = statusFixture().route;
  const diagnostics = (await base(request('household_status_read', {}))).result.structuredContent;
  assert.deepEqual([diagnostics.sources_unavailable, diagnostics.sources_retried_once], [{}, []]);
  let attempts = 0;
  const pauses = [];
  const healthy = {evidence: {temperature: {data: {celsius: 61}}, memory: {data: {MemAvailable: 2}}, throttling: {data: null}}};
  const busyOnce = statusFixture({host_diagnostics: () => (attempts++ === 0 ? 'operation_unavailable' : healthy)}, pauses);
  const recovered = (await busyOnce.route(request('household_status_read', {}))).result.structuredContent;
  assert.deepEqual(pauses, [1500]);
  assert.deepEqual(recovered.sources_retried_once, ['host_diagnostics']);
  assert.deepEqual(recovered.sources_unavailable, {});
  assert.equal(recovered.components[0].facts.temperature_celsius, 61);
  assert.equal(busyOnce.calls.filter(([name]) => name === 'host_diagnostics').length, 2);
  const stillBusy = statusFixture({host_diagnostics: 'operation_unavailable'});
  const lost = (await stillBusy.route(request('household_status_read', {}))).result.structuredContent;
  assert.deepEqual(lost.sources_unavailable, {host_diagnostics: 'operation_unavailable'});
  assert.equal(stillBusy.calls.filter(([name]) => name === 'host_diagnostics').length, 2);
  const host = lost.components[0];
  assert.deepEqual([host.state, host.certainty], ['attention', 'medium']);
  assert.deepEqual(host.reasons, ['swap_warning', 'host_diagnostics_operation_unavailable']);
  assert.equal(host.facts.temperature_celsius, null);
  // Other refusals are not retried, and free text never becomes a reason.
  const refused = statusFixture({host_diagnostics: 'Broker said: no'});
  const named = (await refused.route(request('household_status_read', {}))).result.structuredContent;
  assert.deepEqual(named.sources_unavailable, {host_diagnostics: 'tool_error'});
  assert.equal(refused.calls.filter(([name]) => name === 'host_diagnostics').length, 1);
});

test('household status keeps unreadable sources unknown and refuses extra arguments', async () => {
  const {route, calls} = statusFixture({ha_states_read: undefined, service_health: undefined, zigbee_devices_read: undefined});
  const bad = await route(request('household_status_read', {view: 'all'}));
  assert.equal(bad.error.code, -32602);
  assert.equal(calls.length, 0);
  const status = (await route(request('household_status_read', {}))).result.structuredContent;
  const by = Object.fromEntries(status.components.map(c => [c.component, c]));
  assert.equal(by.host.state, 'unknown');
  assert.equal(by.homeassistant.state, 'unknown');
  assert.equal(by.zigbee.state, 'unknown');
  assert.ok(status.summary.unknown.includes('host'));
  const critical = statusFixture({service_health: {data: [{service: 'nodered', state: 'exited', health: 'unknown'}]}});
  const down = (await critical.route(request('household_status_read', {}))).result.structuredContent;
  assert.equal(down.overall, 'critical');
  assert.deepEqual(down.components.find(c => c.component === 'nodered').reasons, ['container_exited']);
});

test('household status reports Zigbee2MQTT, the coordinator, Zigbee routers and the internet router from their producers', async () => {
  const at = new Date(now - 20000).toISOString();
  const scanAt = new Date(now - 1200000).toISOString();
  const network = {state: 'observed', network_monitor: {phase: 'online', incident_open: false, last_outage_at: '2025-12-28T06:01:21Z'},
    path_scan: {status: 'ok', at: scanAt, producer_interval_seconds: 3600}, open_route_incidents: 2,
    coordinator: {firmware: {type: 'ZStack3x0', revision: 20261129}, last_backup_at: at, last_backup_age_seconds: 20, adapter_errors_24h: 0},
    zigbee2mqtt: {last_start_at: at, log_24h: {errors: 3, warnings: 1, adapter_errors: 0, complete: true}}};
  const entities = [{entity_id: 'binary_sensor.zigbee2mqtt_bridge_connection_state', state: 'on', available: true, measured_at: at},
    {entity_id: 'sensor.zigbee2mqtt_bridge_version', state: '2.14.4', available: true},
    {entity_id: 'sensor.roteador_internet', state: 'conectada', available: true, measured_at: at},
    {entity_id: 'sensor.roteador_wi_fi_24_ghz_canal', state: '6', available: true},
    {entity_id: 'sensor.roteador_portas_com_link', state: 'unavailable', available: false}];
  const zigbee = {state: 'observed', total: 3, window_end: at, items: [{device: 'a', type: 'Router', availability: 'online'},
    {device: 'b', type: 'Router', availability: 'offline'}, {device: 'c', type: 'EndDevice', availability: 'online'}]};
  const read = async (overrides) => {
    const {route} = statusFixture({ha_states_read: {state: 'observed', observed_at: at, entities}, zigbee_devices_read: zigbee, ...overrides});
    const status = (await route(request('household_status_read', {}))).result.structuredContent;
    return Object.fromEntries(status.components.map(c => [c.component, c]));
  };
  const by = await read({diagnose: view => view === 'zigbee_network' ? network : {}});
  assert.deepEqual([by.zigbee2mqtt.state, by.zigbee2mqtt.certainty], ['ok', 'high']);
  assert.deepEqual(by.zigbee2mqtt.reasons, ['bridge_connected_to_mqtt', 'nodered_network_online']);
  assert.equal(by.zigbee2mqtt.facts.version, '2.14.4');
  assert.equal(by.zigbee2mqtt.age_seconds, 20);
  assert.deepEqual([by.zigbee_coordinator.state, by.zigbee_coordinator.certainty], ['ok', 'high']);
  assert.deepEqual(by.zigbee_coordinator.reasons, ['path_scan_ok_within_producer_cadence', 'no_adapter_error_24h']);
  assert.equal(by.zigbee_coordinator.facts.firmware.revision, 20261129);
  assert.equal(by.zigbee.routers, undefined);
  assert.deepEqual([by.zigbee_routers.state, by.zigbee_routers.certainty, by.zigbee_routers.reasons], ['attention', 'high', ['routers_offline']]);
  assert.deepEqual([by.zigbee_routers.routers, by.zigbee_routers.offline_devices], [{total: 2, online: 1, offline: 1, unknown: 0}, ['b']]);
  const meshUp = await read({zigbee_devices_read: {...zigbee, items: zigbee.items.map(item => ({...item, availability: 'online'}))}, diagnose: () => network});
  assert.deepEqual([meshUp.zigbee_routers.state, meshUp.zigbee_routers.reasons], ['ok', ['all_routers_online']]);
  // Roles: a battery end device offline beyond the passive timeout is reported apart from routers and mains devices.
  const sleepy = await read({zigbee_devices_read: {...zigbee, total: 4, items: [...zigbee.items,
    {device: 'd', type: 'EndDevice', power: 'Battery', availability: 'offline'}]}, diagnose: () => network});
  assert.deepEqual(sleepy.zigbee.reasons, ['devices_offline', 'routers_offline', 'battery_end_devices_silent_beyond_passive_timeout']);
  assert.deepEqual(sleepy.zigbee.roles.battery_end_devices, {total: 1, online: 0, offline: 1, unknown: 0, offline_devices: ['d']});
  assert.deepEqual(sleepy.zigbee.roles.routers.offline_devices, ['b']);
  assert.match(sleepy.zigbee.availability_basis, /sleeping_battery_devices_stay_online/);
  const noRouter = await read({zigbee_devices_read: {...zigbee, total: 1, items: [zigbee.items[2]]}, diagnose: () => network});
  assert.deepEqual([noRouter.zigbee_routers.state, noRouter.zigbee_routers.reasons], ['unknown', ['no_router_paired']]);
  assert.deepEqual([by.router.state, by.router.reasons], ['ok', ['wan_connected']]);
  assert.deepEqual(by.router.facts, {wifi_24ghz_channel: '6', wifi_5ghz_channel: null, ports_with_link: null, connected_clients: null});
  // A disconnected bridge is critical; an offline Node-RED phase is critical even with the bridge connected.
  const off = await read({ha_states_read: {state: 'observed', observed_at: at, entities: entities.map(e => e.entity_id.endsWith('connection_state') ? {...e, state: 'off'} : e)},
    diagnose: () => network});
  assert.deepEqual([off.zigbee2mqtt.state, off.zigbee2mqtt.reasons], ['critical', ['bridge_disconnected_from_mqtt']]);
  const down = await read({diagnose: () => ({...network, network_monitor: {...network.network_monitor, phase: 'offline'}})});
  assert.deepEqual([down.zigbee2mqtt.state, down.zigbee2mqtt.reasons[1]], ['critical', 'nodered_network_offline']);
  // A scan older than twice the producer cadence or a failed scan needs attention; adapter errors too.
  const stale = await read({diagnose: () => ({...network, path_scan: {...network.path_scan, at: new Date(now - 7300000).toISOString()},
    coordinator: {...network.coordinator, adapter_errors_24h: 2}})});
  assert.deepEqual(stale.zigbee_coordinator.reasons, ['path_scan_older_than_producer_cadence', 'adapter_errors_24h']);
  // Without the diagnostics view or router evidence the components stay unknown, never ok.
  const missing = await read({diagnose: () => { throw Error('down'); },
    ha_states_read: {state: 'observed', observed_at: at, entities: entities.filter(e => !e.entity_id.startsWith('sensor.roteador_internet'))}});
  assert.deepEqual([missing.zigbee_coordinator.state, missing.zigbee_coordinator.reasons], ['unknown', ['path_scan_diagnostics_broker_unavailable']]);
  assert.deepEqual([missing.zigbee2mqtt.state, missing.zigbee2mqtt.certainty], ['ok', 'medium']);
  assert.deepEqual([missing.router.state, missing.router.reasons], ['unknown', ['router_state_unread']]);
  const wan = await read({ha_states_read: {state: 'observed', observed_at: at, entities: entities.map(e => e.entity_id === 'sensor.roteador_internet' ? {...e, state: 'desconectada'} : e)},
    diagnose: () => network});
  assert.deepEqual([wan.router.state, wan.router.reasons], ['critical', ['wan_disconnected']]);
});

// automation_runs is a household-diagnostics view, forwarded with exactly host and view.
{
  const calls = [];
  const route = makeInfrastructureRoute(async () => ({}), () => {}, {
    diagnose: async (view, args) => { calls.push([view, args]); return {state: 'observed', runs: []}; }});
  const reply = await route({jsonrpc: '2.0', id: 91, method: 'tools/call', params: {name: 'infrastructure_read', arguments: {host: 'raspberry', view: 'automation_runs'}}});
  assert.equal(reply.result.structuredContent.state, 'observed');
  assert.deepEqual(calls.map(c => c[0]), ['automation_runs']);
  const refused = await route({jsonrpc: '2.0', id: 92, method: 'tools/call', params: {name: 'infrastructure_read', arguments: {host: 'raspberry', view: 'automation_runs', extra: 1}}});
  assert.equal(refused.error.message, 'observation_parameters_refused');
  console.log('automation_runs view forwarded');
}

test('household status reads the isolated MQTT probe for mosquitto and keeps the container-only view without it', async () => {
  const probe = {state: 'observed', observed_at: '2026-01-01T00:00:00Z', probe_result: 'ok', failed_step: null, round_trip_ms: 0.1,
    isolation: 'device_topic_withheld', fresh: true};
  const mosq = async diagnose => {
    const status = (await statusFixture({diagnose}).route(request('household_status_read', {}))).result.structuredContent;
    return status.components.find(c => c.component === 'mosquitto');
  };
  const ok = await mosq(view => view === 'mqtt_probe' ? probe : {});
  assert.deepEqual([ok.state, ok.certainty, ok.reasons], ['ok', 'high', ['running_functional_probe_ok']]);
  assert.equal(ok.facts.isolation, 'device_topic_withheld');
  const failed = await mosq(view => view === 'mqtt_probe' ? {...probe, probe_result: 'failed', failed_step: 'subscribe'} : {});
  assert.deepEqual([failed.state, failed.reasons], ['critical', ['functional_probe_failed_at_subscribe']]);
  const stale = await mosq(view => view === 'mqtt_probe' ? {...probe, state: 'stale', fresh: false} : {});
  assert.deepEqual([stale.state, stale.reasons], ['attention', ['running_functional_probe_stale']]);
  const leaky = await mosq(view => view === 'mqtt_probe' ? {...probe, probe_result: 'isolation_not_proven'} : {});
  assert.deepEqual([leaky.state, leaky.reasons], ['attention', ['functional_probe_isolation_not_proven']]);
  const absent = await mosq(view => { if (view === 'mqtt_probe') throw Error('down'); return {}; });
  assert.deepEqual([absent.state, absent.certainty, absent.reasons], ['ok', 'medium', ['running_without_healthcheck']]);
});

// mqtt_probe is a household-diagnostics view, forwarded with exactly host and view.
{
  const calls = [];
  const route = makeInfrastructureRoute(async () => ({}), () => {}, {
    diagnose: async (view, args) => { calls.push([view, args]); return {state: 'observed', probe_result: 'ok'}; }});
  const reply = await route({jsonrpc: '2.0', id: 93, method: 'tools/call', params: {name: 'infrastructure_read', arguments: {host: 'raspberry', view: 'mqtt_probe'}}});
  assert.equal(reply.result.structuredContent.probe_result, 'ok');
  assert.deepEqual(calls.map(c => c[0]), ['mqtt_probe']);
}

test('collector_recovery forwards exact shapes to the fixed broker and shows open incidents in household status', async () => {
  const sent = [];
  const audit = [];
  const ledger = {state: 'observed', observed_at: '2026-01-01T00:00:00Z',
    collectors: [{collector: 'router', evidence: {state: 'stale'}}, {collector: 'throttling', evidence: {state: 'fresh'}},
      {collector: 'external_heartbeat', evidence: {state: 'failing'}}],
    incidents: [{incident_id: 'a'.repeat(32), collector: 'router', state: 'open', opened_at: '2026-01-01T00:00:00Z', detections: 3,
      reason: 'evidence_older_than_stale_after'}],
    operations: [{operation_id: 'b'.repeat(32), incident_id: 'a'.repeat(32), collector: 'router', status: 'outcome_unknown'}]};
  const recover = async args => { sent.push(args); return args.step === 'plan' ? {ok: false, error: 'minimum_spacing_not_elapsed'}
    : {ok: true, result: args.step === 'status' ? ledger : {status: 'recovered'}}; };
  const route = makeInfrastructureRoute(async () => ({result: {tools: []}}), row => audit.push(row), {diagnose: async () => ({}), recover});
  const call = (id, args) => route({jsonrpc: '2.0', id, method: 'tools/call', params: {name: 'collector_recovery', arguments: {host: 'raspberry', ...args}}});
  const listed = (await route({jsonrpc: '2.0', id: 1, method: 'tools/list'})).result.tools.find(t => t.name === 'collector_recovery');
  assert.equal(listed.annotations.readOnlyHint, false);
  assert.deepEqual(listed.inputSchema.properties.step.enum, ['status', 'plan', 'apply', 'reconcile']);
  assert.equal((await call(2, {step: 'status'})).result.structuredContent.collectors.length, 3);
  const refused = (await call(3, {step: 'plan', collector: 'router'})).result;
  assert.deepEqual([refused.isError, refused.content[0].text], [true, 'minimum_spacing_not_elapsed']);
  assert.equal((await call(4, {step: 'apply', operation_id: 'c'.repeat(32)})).result.structuredContent.status, 'recovered');
  for (const bad of [{step: 'plan', collector: 'homeassistant'}, {step: 'plan'}, {step: 'apply', operation_id: '../x'},
    {step: 'status', collector: 'router'}, {step: 'restart', collector: 'router'}, {step: 'apply', operation_id: 'c'.repeat(32), unit: 'x'}]) {
    assert.equal((await call(9, bad)).error.message, 'collector_recovery_parameters_refused');
  }
  assert.deepEqual(sent.map(a => a.step), ['status', 'plan', 'apply']);
  assert.deepEqual(audit.map(a => [a.step, a.outcome]), [['status', 'ok'], ['plan', 'refused'], ['apply', 'ok']]);
  const down = (await makeInfrastructureRoute(async () => ({}), () => {}, {diagnose: async () => ({}),
    recover: async () => { throw Error('collector_recovery_unavailable'); }})({jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: {name: 'collector_recovery', arguments: {host: 'raspberry', step: 'status'}}})).result;
  assert.deepEqual([down.isError, down.structuredContent.reason], [true, 'collector_recovery_unavailable']);

  const status = (await statusFixture({recover: async () => ({ok: true, result: ledger})}).route(request('household_status_read', {}))).result.structuredContent;
  const collectors = status.components.find(c => c.component === 'collectors');
  assert.deepEqual([collectors.state, collectors.reasons], ['attention', ['router_stale', 'external_heartbeat_failing', 'router_operation_outcome_unknown']]);
  assert.equal(collectors.open_incidents[0].detections, 3);
  const gone = (await statusFixture({recover: async () => ({ok: false, error: 'collector_recovery_unavailable'})}).route(request('household_status_read', {}))).result.structuredContent;
  assert.deepEqual(gone.components.find(c => c.component === 'collectors').state, 'unknown');
});

test('flow_proofs correlates each critical flow decision with fixed Recorder windows and says what is not provable', async () => {
  const now = Date.parse('2026-01-10T12:00:00Z'), s = now / 1000;
  const at = sec => new Date(sec * 1000).toISOString();
  const records = {state: 'observed', flows: {
    alarm: {state: 'observed', desired: 'arm', decided_ts: s - 3600, decided_at: at(s - 3600), source: 'home_assistant_event'},
    garage_gate: {state: 'observed', pulse_ts: s - 600, last_pulse_at: at(s - 600), relay_reported_state: 'OFF'},
    zigbee_monitor: {state: 'observed', phase: 'online', outage_ts: s - 9 * 86400, recovery_ts: s - 9 * 86400 + 400, last_outage_at: at(s - 9 * 86400)}}};
  const calls = [];
  const evidence = async anchors => { calls.push(anchors); return {state: 'observed', evidence: {
    alarm: {state: 'observed', transitions: [{ts: s - 3720, at: at(s - 3720), state: 'disarmed'}, {ts: s - 3590, at: at(s - 3590), state: 'arming'},
      {ts: s - 3530, at: at(s - 3530), state: 'armed_away'}]},
    garage_relay: {state: 'observed', transitions: [{ts: s - 630, at: at(s - 630), state: 'off'}, {ts: s - 599.6, at: at(s - 599.6), state: 'on'},
      {ts: s - 598.9, at: at(s - 598.9), state: 'off'}]}}}; };
  const route = makeInfrastructureRoute(async () => ({}), () => {}, {clock: () => now, flowEvidence: evidence,
    diagnose: async view => view === 'critical_flow_records' ? records : {}});
  const read = async () => (await route({jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: {name: 'infrastructure_read', arguments: {host: 'raspberry', view: 'flow_proofs'}}})).result.structuredContent;
  const out = await read();
  const by = Object.fromEntries(out.proofs.map(p => [p.flow, p]));
  assert.deepEqual(Object.keys(calls[0]).sort(), ['alarm', 'garage_relay'], 'decisions older than the Recorder window are not requested');
  assert.deepEqual([by.alarm.verdict, by.alarm.reason], ['confirmed', 'panel_reached_desired_state_after_decision']);
  assert.deepEqual([by.garage_gate.verdict, by.garage_gate.gate_position], ['confirmed', 'not_observable_no_position_sensor']);
  assert.deepEqual([by.zigbee_monitor.verdict, by.zigbee_monitor.reason], ['insufficient_evidence', 'decision_older_than_recorder_window_7d']);
  assert.ok(out.coverage.includes('time_proximity_is_not_causation'));
  assert.deepEqual(out.vehicle_remote_command, {state: 'unknown', collection_error: 'flow_record_missing'});
  records.flows.vehicle_remote_command = {state: 'observed', attempts: [{attempt_id: 'nr-a-00000001', notice_state: 'sent_to_hub'}],
    last_attempt_id: 'nr-a-00000001'};
  assert.equal((await read()).vehicle_remote_command.attempts[0].notice_state, 'sent_to_hub', 'attempt records pass through unchanged');
  delete records.flows.vehicle_remote_command;

  records.flows.alarm.desired = 'disarm';
  records.flows.garage_gate.pulse_ts = s - 900;
  const second = Object.fromEntries((await read()).proofs.map(p => [p.flow, p]));
  assert.deepEqual([second.alarm.verdict, second.alarm.reason], ['divergent', 'panel_not_in_desired_state_15min_after_decision']);
  assert.deepEqual([second.garage_gate.verdict, second.garage_gate.reason], ['insufficient_evidence', 'relay_transition_not_retained_near_pulse']);

  const down = makeInfrastructureRoute(async () => ({}), () => {}, {clock: () => now, flowEvidence: async () => { throw Error('x'); },
    diagnose: async view => view === 'critical_flow_records' ? records : {}});
  const unavailable = (await down({jsonrpc: '2.0', id: 8, method: 'tools/call',
    params: {name: 'infrastructure_read', arguments: {host: 'raspberry', view: 'flow_proofs'}}})).result.structuredContent;
  assert.ok(unavailable.proofs.filter(p => p.flow !== 'zigbee_monitor').every(p => p.reason === 'recorder_evidence_unavailable'));
});

test('offsite backup reports whether the last isolated restore test used the latest bundle, by fingerprint', async () => {
  const offsite = async diagnose => (await statusFixture({diagnose}).route(request('household_status_read', {})))
    .result.structuredContent.components.find(c => c.component === 'offsite_backup');
  const fp = 'a'.repeat(64);
  const linked = await offsite(view => view === 'restore_linkage' ? {state: 'observed', linkage: 'restore_test_covers_latest_backup',
    latest_backup: {bundle_sha256: fp}, last_restore_test: {bundle_sha256: fp}} : {});
  assert.ok(linked.reasons.includes('restore_test_covers_latest_backup'));
  assert.deepEqual([linked.restore_test_bundle, linked.latest_backup_bundle], [fp, fp]);
  const older = await offsite(view => view === 'restore_linkage' ? {state: 'observed', linkage: 'restore_test_bundle_unidentified',
    latest_backup: {bundle_sha256: fp}, last_restore_test: {bundle_sha256: null}} : {});
  assert.ok(older.reasons.includes('restore_test_bundle_unidentified'));
  assert.equal(older.state, linked.state, 'the restore test never changes the backup state');
  const down = await offsite(view => { if (view === 'restore_linkage') throw Error('down'); return {}; });
  assert.ok(down.reasons.includes('restore_linkage_diagnostics_broker_unavailable'));
});

test('zigbee proof requires the bridge to come back after it went down, not the on state from before the outage', async () => {
  const now = Date.parse('2026-01-10T12:00:00Z'), s = now / 1000;
  const at = sec => new Date(sec * 1000).toISOString();
  const row = (ts, state) => ({ts, at: at(ts), state});
  const records = {state: 'observed', flows: {zigbee_monitor: {state: 'observed', phase: 'online', outage_ts: s - 3000, recovery_ts: s - 2900}}};
  let transitions = [row(s - 3600, 'on'), row(s - 3010, 'off')];
  const route = makeInfrastructureRoute(async () => ({}), () => {}, {clock: () => now,
    flowEvidence: async () => ({state: 'observed', evidence: {zigbee_outage: {state: 'observed', transitions},
      zigbee_recovery: {state: 'observed', transitions}}}),
    diagnose: async view => view === 'critical_flow_records' ? records : {}});
  const zigbee = async () => (await route({jsonrpc: '2.0', id: 9, method: 'tools/call', params: {name: 'infrastructure_read',
    arguments: {host: 'raspberry', view: 'flow_proofs'}}})).result.structuredContent.proofs.find(p => p.flow === 'zigbee_monitor');
  const before = await zigbee();
  assert.deepEqual([before.verdict, before.reason], ['insufficient_evidence', 'bridge_recovery_after_outage_not_retained_near_flow_recovery']);
  transitions = [...transitions, row(s - 2905, 'on')];
  const after = await zigbee();
  assert.deepEqual([after.verdict, after.reason, after.bridge_up_at], ['confirmed', 'bridge_outage_and_recovery_match_flow', at(s - 2905)]);
  assert.ok(Date.parse(after.bridge_up_at) > Date.parse(after.bridge_down_at));
});

{
  const route = makeInfrastructureRoute(async () => ({}), () => {}, {
    diagnose: async () => ({target_service: {source: 'external_service_v1', delivery: 'not_verified',
      by_target: {lamp_a: {count: 3}, lamp_b: {count: 1}}, events: [{device:'lamp_a'}, {device:'lamp_b'}]}})});
  const read = target => route({jsonrpc:'2.0', id:1, method:'tools/call', params:{name:'infrastructure_read',
    arguments:{host:'raspberry', view:'automation_runs', target}}});
  const result = (await read('lamp_a')).result.structuredContent;
  assert.deepEqual(result.service, {count:3});
  assert.deepEqual(result.events, [{device:'lamp_a'}]);
  assert.equal(result.delivery, 'not_verified');
  assert.equal((await read('../')).error.code, -32602);
  assert.equal((await read('lamp_c')).result.structuredContent.state, 'unknown');
}
