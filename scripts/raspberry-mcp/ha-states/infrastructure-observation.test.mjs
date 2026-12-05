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

function statusFixture(overrides = {}, pauses = []) {
  const calls = [];
  const at = '2026-01-01T08:29:50.000Z';
  const sensors = ['temperature', 'cpu', 'load', 'memory', 'swap', 'storage', 'hardware'].flatMap(m => ['warning', 'critical']
    .map(s => ({entity_id: `binary_sensor.raspberry_pi_${m}_${s}`, state: m === 'swap' && s === 'warning' ? 'on' : 'off', available: true})));
  const replies = {
    service_health: {observed_at: at, data: [{service: 'homeassistant', state: 'running', health: 'healthy'},
      {service: 'nodered', state: 'running', health: 'healthy'}, {service: 'mosquitto', state: 'running', health: 'not_configured'}]},
    host_diagnostics: {evidence: {temperature: {data: {celsius: 61}}, memory: {data: {MemAvailable: 2, MemTotal: 8, SwapFree: 0, SwapTotal: 2}},
      throttling: {collection_error: 'device_unavailable_to_unprivileged_private_devices_broker', data: null}}},
    ha_states_read: {state: 'observed', observed_at: at, entities: [...sensors,
      {entity_id: 'sensor.raspberry_pi_throttled_hex', state: '0x0', available: true}]},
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
    ['service_health', 'host_diagnostics', 'ha_states_read', 'backup_results', 'events_status', 'zigbee_devices_read']);
  assert.equal(calls[2][1].entity_ids.length, 22);
  assert.equal(by.host.state, 'attention');
  assert.deepEqual(by.host.reasons, ['swap_warning']);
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

test('household status says throttling is not observable when Home Assistant has no throttled bits', async () => {
  const observed = now / 1000 - 30;
  const {route} = statusFixture({ha_states_read: {state: 'observed', observed_at: observed, entities: [
    ...['temperature', 'cpu', 'load', 'memory', 'swap', 'storage', 'hardware'].flatMap(m => ['warning', 'critical']
      .map(s => ({entity_id: `binary_sensor.raspberry_pi_${m}_${s}`, state: 'off', available: true}))),
    {entity_id: 'sensor.raspberry_pi_throttled_hex', state: 'not_supported', available: true}]}});
  const host = (await route(request('household_status_read', {}))).result.structuredContent.components[0];
  assert.deepEqual([host.state, host.certainty], ['ok', 'medium']);
  assert.deepEqual(host.reasons, ['no_home_assistant_host_warning', 'throttling_not_observable']);
  assert.equal(host.facts.throttling_source, 'unavailable');
  assert.equal(host.age_seconds, 30);
  assert.equal(host.observed_at, new Date(observed * 1000).toISOString());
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
