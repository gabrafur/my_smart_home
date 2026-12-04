import {randomUUID} from 'node:crypto';
import {recorderSimulationCases, simulateRecorderRepack} from './recorder-dry-run.mjs';

const host = {type: 'string', enum: ['raspberry']};
const timestamp = {type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,6})?(?:Z|\\+00:00)$'};
const timePattern = new RegExp(timestamp.pattern);
const digest = /^[a-f0-9]{64}$/;
const receiptTool = 'events_delivery_receipt_read';
const views = ['host', 'scheduled_jobs', 'nodered_comparison', 'recorder_cycle', 'nodered_simulation',
  'backup_lineage', 'storage_trends', 'eap650', 'zigbee_network', 'automation_runs'];
const annotations = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false};
const tools = [
  {name: 'incident_timeline_read',
    description: 'Read one 15, 60 or 240 minute UTC window ending in the past day. Correlates retained Recorder starts, Node-RED log groups, Zigbee outage starts, host observations and backup receipts. Coverage is separate for each source. Time proximity cannot establish cause.',
    inputSchema: {type: 'object', additionalProperties: false, required: ['host', 'window_end', 'window_minutes'],
      properties: {host, window_end: timestamp, window_minutes: {type: 'integer', enum: [15, 60, 240]}}}, annotations},
  {name: 'infrastructure_read',
    description: 'Read sanitized host evidence, scheduled jobs, Node-RED configuration or passive flow proof, backup lineage, storage trends, EAP650 coverage or zigbee_network (Node-RED Zigbee network phase, last hourly path scan, open route incidents, coordinator firmware, last coordinator backup, adapter errors and Zigbee2MQTT log counts of the last 24h). automation_runs correlates the last persisted exterior-lighting operation (Node-RED context: operation, expected state, issue time) with the targets of the deployed flow and what Zigbee2MQTT logged per target (previous state, reported change, failed command), with a verdict per target (confirmed, divergent, insufficient_evidence and the reason), the confirmation recorded by the flow and state changes of the last 24h outside any operation (never attributed to the flow); the trigger is not recorded by the flow. nodered_simulation requires a fixed synthetic Recorder scenario. No controls or network probes.',
    inputSchema: {type: 'object', additionalProperties: false, required: ['host', 'view'],
      properties: {host, view: {type: 'string', enum: views}, scenario: {type: 'string', enum: recorderSimulationCases}}}, annotations},
  {name: receiptTool,
    description: 'Read the exact retained batch of the authenticated principal. Separates membership, webhook outcome and unknown assistant processing or result. No resend.',
    inputSchema: {type: 'object', additionalProperties: false, required: ['host', 'batch_id'],
      properties: {host, batch_id: {type: 'string', pattern: digest.source}}}, annotations},
];
const iso = value => new Date(value).toISOString();
const time = value => typeof value === 'string' && timePattern.test(value) ? Date.parse(value) : NaN;
const knownCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const rows = value => Array.isArray(value) ? value : [];
const unavailable = reason => ({state: 'unknown', collection_error: reason});
const code = /^[a-z][a-z0-9_]{1,63}$/;

// household_status_read (B5, 02/12/2026): one read that composes the existing read-only tools into a per-component
// view. It decides nothing new: host warnings are Home Assistant's own Raspberry Pi warning/critical sensors,
// backup freshness comes from backup_results (producer cadence), and every component keeps its source, age,
// dependencies and certainty. A source that cannot be read stays unknown, never ok.
const statusTool = 'household_status_read';
const HOST_METRICS = ['temperature', 'cpu', 'load', 'memory', 'swap', 'storage', 'hardware'];
const HOST_ENTITIES = [...HOST_METRICS.flatMap(m => [`binary_sensor.raspberry_pi_${m}_warning`,
  `binary_sensor.raspberry_pi_${m}_critical`]), 'sensor.raspberry_pi_throttled_hex'];
const SERVICE_DEPENDENCIES = {homeassistant: ['host'], nodered: ['host', 'homeassistant', 'mosquitto'], mosquitto: ['host']};
const BRIDGE = 'binary_sensor.zigbee2mqtt_bridge_connection_state';
const BRIDGE_VERSION = 'sensor.zigbee2mqtt_bridge_version';
const ROUTER = {internet: 'sensor.roteador_internet', wifi_24ghz_channel: 'sensor.roteador_wi_fi_24_ghz_canal',
  wifi_5ghz_channel: 'sensor.roteador_wi_fi_5_ghz_canal', ports_with_link: 'sensor.roteador_portas_com_link',
  connected_clients: 'sensor.roteador_clientes_conectados'};
const STATUS_ENTITIES = [...HOST_ENTITIES, BRIDGE, BRIDGE_VERSION, ...Object.values(ROUTER)];
const statusDescriptor = {name: statusTool,
  description: 'Read one per-component household status: Home Assistant, Node-RED and MQTT health, Raspberry host warnings (Home Assistant Raspberry Pi warning/critical sensors, including undervoltage and throttling), Git and offsite backups with freshness by producer cadence, assistant event delivery, Zigbee2MQTT (bridge connection and Node-RED network phase), the Zigbee coordinator (hourly path scan, adapter errors, firmware), Zigbee device availability, Zigbee routers (component zigbee_routers: mesh relays online/offline), and the internet router (component router) (WAN link, Wi-Fi channels, ports). Each component has state (ok, attention, critical or unknown), reasons, certainty, source, observed_at/age and dependencies. Composes existing read-only tools; an unreadable source stays unknown. No actions.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['host'], properties: {host}}, annotations};
tools.push(statusDescriptor);

// Brokers report observed_at as an ISO string or as epoch seconds (ha_states_read).
const instant = at => typeof at === 'number' && Number.isFinite(at) ? at * 1000 : time(at);
const stampOf = at => Number.isFinite(instant(at)) ? iso(instant(at)) : null;
const age = (at, now) => Number.isFinite(instant(at)) ? Math.max(0, Math.round((now - instant(at)) / 1000)) : null;
const component = (name, fields) => ({component: name, state: 'unknown', reasons: [], certainty: 'low',
  source: null, observed_at: null, age_seconds: null, dependencies: [], ...fields});

function serviceComponents(health, now) {
  const listed = rows(health?.data);
  return Object.keys(SERVICE_DEPENDENCIES).map(service => {
    const row = listed.find(item => item?.service === service);
    const base = {source: 'service_health', observed_at: stampOf(health?.observed_at), age_seconds: age(health?.observed_at, now),
      dependencies: SERVICE_DEPENDENCIES[service]};
    if (!row) return component(service, {...base, reasons: [health ? 'service_not_listed' : 'service_health_unavailable']});
    if (row.state !== 'running') return component(service, {...base, state: 'critical', certainty: 'high', reasons: [`container_${row.state}`]});
    if (row.health === 'healthy') return component(service, {...base, state: 'ok', certainty: 'high', reasons: ['running_healthcheck_healthy']});
    if (row.health === 'not_configured') return component(service, {...base, state: 'ok', certainty: 'medium', reasons: ['running_without_healthcheck']});
    return component(service, {...base, state: 'attention', certainty: 'high', reasons: [`healthcheck_${row.health}`]});
  });
}

function hostComponent(states, diagnostics, now, diagnosticsFailure) {
  const byId = Object.fromEntries(rows(states?.entities).map(row => [row?.entity_id, row]));
  const reasons = [];
  let unknown = 0;
  let level = 0;
  const throttling = diagnostics?.evidence?.throttling;
  const hex = byId['sensor.raspberry_pi_throttled_hex'];
  const vcgencmd = Boolean(throttling?.data) && !throttling.collection_error;
  // The hardware sensors read throttling bits that Home Assistant takes from vcgencmd; with throttled_hex
  // not_supported those bits are absent and an `off` hardware sensor proves nothing (B8, 02/12/2026).
  const hexKnown = Boolean(hex?.available) && /^0x[0-9a-f]{1,8}$/i.test(hex.state ?? '');
  const throttlingObservable = vcgencmd || hexKnown;
  for (const metric of HOST_METRICS) {
    if (metric === 'hardware' && !throttlingObservable) continue;
    for (const [severity, rank] of [['critical', 2], ['warning', 1]]) {
      const row = byId[`binary_sensor.raspberry_pi_${metric}_${severity}`];
      if (!row?.available) unknown += 1;
      else if (row.state === 'on') { reasons.push(`${metric}_${severity}`); level = Math.max(level, rank); }
    }
  }
  const memory = diagnostics?.evidence?.memory?.data;
  const filesystem = diagnostics?.evidence?.filesystem?.data;
  const facts = {
    temperature_celsius: diagnostics?.evidence?.temperature?.data?.celsius ?? null,
    memory_available_bytes: memory?.MemAvailable ?? null, memory_total_bytes: memory?.MemTotal ?? null,
    swap_free_bytes: memory?.SwapFree ?? null, swap_total_bytes: memory?.SwapTotal ?? null,
    filesystem_available_bytes: filesystem?.available_bytes ?? null, filesystem_total_bytes: filesystem?.total_bytes ?? null,
    throttled_hex: hex?.available ? hex.state : null,
    throttling_source: vcgencmd ? 'host_diagnostics_vcgencmd' : hexKnown ? 'home_assistant_raspberry_pi_metrics' : 'unavailable',
  };
  const read = states && states.state === 'observed';
  if (!read) reasons.push(`home_assistant_host_sensors_${states?.reason ?? states?.collection_error ?? 'unavailable'}`);
  else if (unknown) reasons.push(`host_sensors_unknown_${unknown}`);
  if (read && !throttlingObservable) reasons.push('throttling_not_observable');
  // Without host_diagnostics the facts are empty and only Home Assistant's sensors decide: say so.
  if (!diagnostics) reasons.push(`host_diagnostics_${diagnosticsFailure ?? 'unavailable'}`);
  const state = !read ? 'unknown' : level === 2 ? 'critical' : level === 1 ? 'attention' : unknown ? 'unknown' : 'ok';
  if (state === 'ok') reasons.unshift('no_home_assistant_host_warning');
  return component('host', {state, reasons,
    certainty: !read ? 'low' : unknown || !throttlingObservable || !diagnostics ? 'medium' : 'high',
    source: 'home_assistant_raspberry_pi_warning_sensors+host_diagnostics', observed_at: stampOf(states?.observed_at),
    age_seconds: age(states?.observed_at, now), dependencies: [], facts,
    rule_owner: 'home_assistant_raspberry_pi_system_health_package'});
}

function backupComponent(name, part, now) {
  const evidence = part?.evidence;
  if (!evidence) return component(name, {source: 'backup_results', reasons: ['backup_evidence_unavailable'], dependencies: ['host']});
  const success = part.status === 'success';
  const fresh = evidence.state !== 'stale' && !evidence.collection_error;
  const restore = part.restoration?.evidence;
  return component(name, {state: !success ? 'attention' : fresh ? 'ok' : 'attention', certainty: 'high',
    reasons: [success ? 'last_result_success' : `last_result_${part.status ?? 'unknown'}_${part.reason ?? 'unknown'}`,
      fresh ? 'within_producer_cadence' : 'older_than_producer_cadence'],
    source: `backup_results.${evidence.source}`, observed_at: evidence.observed_at ?? null, age_seconds: age(evidence.observed_at, now),
    dependencies: ['host', 'internet'],
    freshness: evidence.freshness ?? null,
    ...(restore ? {last_restore_test_at: restore.observed_at ?? null, last_restore_test_age_seconds: age(restore.observed_at, now)} : {})});
}

function eventsComponent(events, now) {
  if (!events) return component('assistant_events', {source: 'events_status', reasons: ['events_status_unavailable'], dependencies: ['host', 'internet']});
  const lease = events.subscription_lease?.state;
  const latest = events.latest_delivery_receipt;
  const grant = events.client_execution_policy?.standing_grant?.active;
  const reasons = [`subscription_${lease ?? 'unknown'}`, `latest_dispatch_${latest?.dispatch_state ?? 'none'}`,
    grant === true ? 'standing_grant_active' : 'standing_grant_inactive'];
  const ok = lease === 'active' && grant === true && (!latest || latest.dispatch_state === 'webhook_accepted');
  return component('assistant_events', {state: ok ? 'ok' : 'attention', certainty: 'medium', reasons,
    source: 'events_status', observed_at: stampOf(events.observed_at), age_seconds: age(events.observed_at, now),
    dependencies: ['host', 'homeassistant', 'internet'], subscription_expires_at: events.subscription_lease?.expires_at ?? null,
    latest_dispatch_at: latest?.intent_at ?? null, uncertain_dispatches: events.dispatch_states?.uncertain ?? null,
    assistant_execution_proven: false});
}

function zigbeeComponent(zigbee, now) {
  const items = rows(zigbee?.items);
  if (!zigbee || !['observed', 'empty', 'partial'].includes(zigbee.state)) {
    return component('zigbee', {source: 'zigbee_devices_read', reasons: [zigbee?.collection_error ?? 'zigbee_unavailable'],
      dependencies: ['host', 'mosquitto']});
  }
  const count = value => items.filter(item => item?.availability === value).length;
  const offline = items.filter(item => item?.availability === 'offline').map(item => item.device).slice(0, 10);
  const complete = !(zigbee.total > items.length);
  return component('zigbee', {state: offline.length ? 'attention' : complete && !count('unknown') ? 'ok' : 'unknown',
    certainty: complete ? 'high' : 'medium', reasons: offline.length ? ['devices_offline'] : complete ? ['no_device_offline'] : ['first_page_only'],
    source: 'zigbee_devices_read', observed_at: zigbee.window_end ?? null, age_seconds: age(zigbee.window_end, now),
    dependencies: ['host', 'mosquitto'], devices: {total: zigbee.total ?? items.length, read: items.length,
      online: count('online'), offline: count('offline'), unknown: count('unknown')}, offline_devices: offline});
}

// Zigbee routers (mains-powered devices that relay the mesh) as their own component (Eva test EVA-MCP-20261203-D:
// router counts nested in the zigbee component were not recognized as a router status). Availability stays
// Zigbee2MQTT's own (zigbee_devices_read); no threshold is computed here.
function zigbeeRoutersComponent(zigbee, now) {
  const items = rows(zigbee?.items);
  if (!zigbee || !['observed', 'empty', 'partial'].includes(zigbee.state)) {
    return component('zigbee_routers', {source: 'zigbee_devices_read', reasons: [zigbee?.collection_error ?? 'zigbee_unavailable'],
      dependencies: ['zigbee2mqtt', 'zigbee_coordinator']});
  }
  const routers = items.filter(item => item?.type === 'Router');
  const count = value => routers.filter(item => item?.availability === value).length;
  const offline = routers.filter(item => item?.availability === 'offline').map(item => item.device).slice(0, 10);
  const complete = !(zigbee.total > items.length);
  const state = offline.length ? 'attention' : !routers.length || count('unknown') || !complete ? 'unknown' : 'ok';
  const reasons = offline.length ? ['routers_offline'] : !routers.length ? [complete ? 'no_router_paired' : 'first_page_only']
    : count('unknown') ? ['router_availability_unknown'] : complete ? ['all_routers_online'] : ['first_page_only'];
  return component('zigbee_routers', {state, certainty: complete ? 'high' : 'medium', reasons, source: 'zigbee_devices_read',
    observed_at: zigbee.window_end ?? null, age_seconds: age(zigbee.window_end, now), dependencies: ['zigbee2mqtt', 'zigbee_coordinator'],
    routers: {total: routers.length, online: count('online'), offline: count('offline'), unknown: count('unknown')},
    offline_devices: offline});
}

// Zigbee2MQTT, coordinator and internet router (03/12/2026). The rules stay with their producers: the bridge
// connection is Zigbee2MQTT's own MQTT state in Home Assistant, the network phase and the path scan cadence are the
// Node-RED Zigbee monitor's, and router freshness is decided by router_status.py (a stale file reads unavailable).
const entityMap = states => Object.fromEntries(rows(states?.entities).map(row => [row?.entity_id, row]));
const rowTime = (row, states) => row?.measured_at ?? states?.observed_at;

function zigbee2mqttComponent(states, network, now) {
  const byId = entityMap(states);
  const bridge = byId[BRIDGE];
  const monitor = network?.network_monitor;
  const facts = {version: byId[BRIDGE_VERSION]?.available ? byId[BRIDGE_VERSION].state : null,
    last_start_at: network?.zigbee2mqtt?.last_start_at ?? null, log_24h: network?.zigbee2mqtt?.log_24h ?? null,
    network_phase: monitor?.phase ?? null, last_outage_at: monitor?.last_outage_at ?? null,
    last_recovery_at: monitor?.last_recovery_at ?? null, open_route_incidents: network?.open_route_incidents ?? null};
  const base = {source: 'home_assistant_zigbee2mqtt_bridge+nodered_zigbee_monitor', dependencies: ['host', 'mosquitto'],
    observed_at: stampOf(rowTime(bridge, states)), age_seconds: age(rowTime(bridge, states), now), facts,
    rule_owner: 'zigbee2mqtt_bridge_state+nodered_monitoramento_zigbee'};
  if (!bridge?.available) return component('zigbee2mqtt', {...base, reasons: [bridge ? 'bridge_state_unavailable' : 'bridge_state_unread']});
  if (bridge.state !== 'on') return component('zigbee2mqtt', {...base, state: 'critical', certainty: 'high', reasons: ['bridge_disconnected_from_mqtt']});
  if (!monitor) return component('zigbee2mqtt', {...base, state: 'ok', certainty: 'medium',
    reasons: ['bridge_connected_to_mqtt', `nodered_network_monitor_${network?.collection_error ?? 'unavailable'}`]});
  if (monitor.phase !== 'online') return component('zigbee2mqtt', {...base, state: monitor.phase === 'offline' ? 'critical' : 'attention',
    certainty: 'high', reasons: ['bridge_connected_to_mqtt', `nodered_network_${monitor.phase}`]});
  return component('zigbee2mqtt', {...base, state: monitor.incident_open ? 'attention' : 'ok', certainty: 'high',
    reasons: ['bridge_connected_to_mqtt', 'nodered_network_online', ...(monitor.incident_open ? ['network_incident_open'] : [])]});
}

function coordinatorComponent(network, now) {
  const scan = network?.path_scan;
  const coordinator = network?.coordinator;
  const log = network?.zigbee2mqtt?.log_24h;
  const base = {source: 'nodered_zigbee_path_scan+zigbee2mqtt_log', dependencies: ['host', 'zigbee2mqtt'],
    observed_at: scan?.at ?? null, age_seconds: scan?.at ? age(scan.at, now) : null,
    facts: {firmware: coordinator?.firmware ?? null, last_backup_at: coordinator?.last_backup_at ?? null,
      last_backup_age_seconds: coordinator?.last_backup_age_seconds ?? null, adapter_errors_24h: coordinator?.adapter_errors_24h ?? null,
      path_scan_status: scan?.status ?? null, path_scan_interval_seconds: scan?.producer_interval_seconds ?? null},
    rule_owner: 'nodered_monitoramento_zigbee_path_policy'};
  if (!scan) return component('zigbee_coordinator', {...base, reasons: [`path_scan_${network?.collection_error ?? 'unavailable'}`]});
  const reasons = [];
  const interval = scan.producer_interval_seconds;
  const scanAge = age(scan.at, now);
  if (scan.status !== 'ok') reasons.push(`path_scan_${scan.status}`);
  if (!interval || scanAge === null) reasons.push('path_scan_cadence_unknown');
  else if (scanAge > 2 * interval) reasons.push('path_scan_older_than_producer_cadence');
  if (coordinator?.adapter_errors_24h > 0) reasons.push('adapter_errors_24h');
  const counted = Number.isSafeInteger(coordinator?.adapter_errors_24h);
  if (reasons.length) return component('zigbee_coordinator', {...base, state: 'attention', certainty: 'high', reasons});
  return component('zigbee_coordinator', {...base, state: 'ok', certainty: counted && log?.complete ? 'high' : 'medium',
    reasons: ['path_scan_ok_within_producer_cadence', counted ? 'no_adapter_error_24h' : 'adapter_errors_not_counted',
      ...(counted && !log?.complete ? ['log_window_partial'] : [])]});
}

function routerComponent(states, now) {
  const byId = entityMap(states);
  const internet = byId[ROUTER.internet];
  const facts = Object.fromEntries(Object.entries(ROUTER).filter(([key]) => key !== 'internet')
    .map(([key, entity]) => [key, byId[entity]?.available ? byId[entity].state : null]));
  const base = {source: 'home_assistant_router_sensors', dependencies: ['host'], facts,
    observed_at: stampOf(rowTime(internet, states)), age_seconds: age(rowTime(internet, states), now),
    rule_owner: 'router_status_freshness'};
  if (!internet?.available) return component('router', {...base, reasons: [internet ? 'router_status_stale_or_unavailable' : 'router_state_unread']});
  if (internet.state === 'conectada') return component('router', {...base, state: 'ok', certainty: 'high', reasons: ['wan_connected']});
  if (internet.state === 'desconectada') return component('router', {...base, state: 'critical', certainty: 'high', reasons: ['wan_disconnected']});
  return component('router', {...base, reasons: ['wan_state_unrecognized']});
}

// The operations broker takes its lock without waiting, so a source read while the client runs another brokered
// call in parallel fails with operation_unavailable (Eva test EVA-MCP-20261203-B lost host_diagnostics this way).
// That source is read once more after a short pause; a source still unreadable is named in sources_unavailable.
const BUSY_RETRY_MS = 1500;
async function householdStatus(read, local, now, pause) {
  const failed = {};
  const retried = [];
  async function source(tool, arguments_) {
    const first = await read(tool, arguments_, failed);
    if (first || failed[tool] !== 'operation_unavailable') return first;
    delete failed[tool];
    retried.push(tool);
    await pause(BUSY_RETRY_MS);
    return read(tool, arguments_, failed);
  }
  const health = await source('service_health');
  const diagnostics = await source('host_diagnostics');
  const states = await source('ha_states_read', {entity_ids: STATUS_ENTITIES});
  const backups = await source('backup_results');
  const events = await source('events_status');
  const zigbee = await source('zigbee_devices_read', {view: 'devices', page_size: 50});
  const network = await local('zigbee_network');
  const components = [hostComponent(states, diagnostics, now, failed.host_diagnostics), ...serviceComponents(health, now),
    backupComponent('git_backup', backups?.data?.git, now), backupComponent('offsite_backup', backups?.data?.offsite, now),
    eventsComponent(events, now), zigbee2mqttComponent(states, network, now), coordinatorComponent(network, now),
    zigbeeComponent(zigbee, now), zigbeeRoutersComponent(zigbee, now), routerComponent(states, now)];
  const ranks = {critical: 3, attention: 2, unknown: 1, ok: 0};
  const worst = components.reduce((a, c) => ranks[c.state] > ranks[a] ? c.state : a, 'ok');
  return {state: 'observed', overall: worst, components, sources_unavailable: failed, sources_retried_once: retried,
    summary: Object.fromEntries(Object.keys(ranks).map(key => [key, components.filter(c => c.state === key).map(c => c.component)])),
    cause_inferred: false,
    coverage: ['composed_from_existing_read_only_tools', 'host_rules_owned_by_home_assistant',
      'backup_freshness_by_producer_cadence', 'unreadable_source_is_unknown', 'not_functional_end_to_end_proof']};
}

function timelineWindow(args, now) {
  const end = time(args.window_end);
  const minutes = args.window_minutes;
  return [15, 60, 240].includes(minutes) && end >= now - 86400000 && end <= now + 1000
    ? {window_start: iso(end - minutes * 60000), window_end: iso(end)} : null;
}

async function timeline(window, minutes, read, local) {
  const chronology = [];
  const sources = {};
  function at(value) {
    const epoch = time(value);
    return Number.isFinite(epoch) && epoch >= time(window.window_start) && epoch <= time(window.window_end) ? iso(epoch) : null;
  }
  function event(source, kind, value, details = {}) {
    const timestamp = at(value);
    if (timestamp) chronology.push({source, kind, at: timestamp, ...details});
  }
  const observer = await local('host');
  const recorder = observer.recorder;
  for (const stamp of rows(recorder?.items)) event('home_assistant_recorder', 'recorder_run_started', stamp);
  const fullyInside = time(recorder?.window_start) <= time(window.window_start) &&
    time(recorder?.window_end) >= time(window.window_end);
  sources.home_assistant_recorder = {
    state: recorder?.state === 'observed' && !fullyInside ? 'partial' : recorder?.state ?? 'unknown',
    collection_error: recorder?.collection_error ??
      (recorder ? null : 'recorder_run_evidence_missing'),
    requested_window: window, observed_at: recorder?.observed_at ?? null,
    source_window_start: recorder?.window_start ?? null, source_window_end: recorder?.window_end ?? null,
    coverage: 'retained_recorder_run_starts_only',
  };
  const nr = await read('log_summary', {service: 'nodered', offset: 0, window_minutes: minutes, window_end: window.window_end});
  const logs = nr?.data;
  for (const row of rows(logs?.events)) {
    event('nodered_log_summary', 'classified_log_group', row.first_seen, {
      last_seen_at: at(row.last_seen), occurrences: knownCount(row.occurrences),
      category: typeof row.category === 'string' && /^[a-z_]{1,48}$/.test(row.category) ? row.category : null,
    });
  }
  sources.nodered_log_summary = {
    state: logs?.status === 'unavailable' || !logs ? 'unknown' : 'partial', observed_at: nr?.observed_at ?? null,
    collection_error: nr?.collection_error ?? (logs ? null : 'nodered_log_evidence_missing'),
    requested_window: window, capped: logs?.truncated ?? null,
    sampled_lines: knownCount(logs?.sampled_lines), unclassified_lines: knownCount(logs?.unclassified_lines),
    undisplayed_groups: knownCount(logs?.total_groups) === null ? null : Math.max(0, logs.total_groups - rows(logs.events).length),
    coverage: 'first_page_of_classified_groups_from_current_container_logs',
  };
  const zigbee = await local('zigbee_outages', window);
  for (const row of rows(zigbee.items)) event('zigbee', 'retained_outage_started', row.at, {count: knownCount(row.count)});
  sources.zigbee = {state: zigbee.state, observed_at: zigbee.observed_at ?? null,
    collection_error: zigbee.collection_error ?? null, omitted_timestamp_groups: zigbee.omitted_timestamp_groups ?? null,
    omitted_or_invalid_rows: zigbee.omitted_or_invalid_rows ?? null, coverage: 'retained_outage_starts_only'};
  for (const row of rows(observer.items)) {
    event('host_observer', 'native_transition', row.at, {role: row.role, action: row.action,
      native_source: row.source, collected_at: row.collected_at, clock_ordered: row.clock_ordered});
  }
  for (const row of rows(observer.samples)) {
    event('host_observer', 'resource_sample', row.at, {metrics: row.metrics});
  }
  sources.host_observer = {state: observer.state === 'unknown' ? 'unknown' : 'partial',
    observed_at: observer.producer_observed_at ?? null, collection_error: observer.collection_error ?? null,
    clock_stable: observer.clock_stable ?? null, evicted_event_records: observer.evicted_event_records ?? null,
    streams: observer.streams ?? null,
    retained_event_start: rows(observer.items)[0]?.at ?? null,
    retained_event_end: rows(observer.items).at(-1)?.at ?? null,
    coverage: 'volatile_event_ring_and_latest_resource_sample_only'};
  const backup = observer.backup_lineage;
  event('backups', 'bundle_captured', backup?.capture_at);
  event('backups', 'remote_copy_created', backup?.remote_created_at);
  event('backups', 'protected_copy_verified', backup?.remote_verified_at);
  event('backups', 'isolated_restore_verified', backup?.restore_finished_at);
  sources.backups = {state: backup?.remote_verified_at || backup?.restore_finished_at ? 'partial' : 'unknown',
    observed_at: recorder?.observed_at ?? null,
    scope: 'latest_verified_copy_and_latest_isolated_restore_receipts_only',
    receipt_lineage: backup?.state ?? 'unknown'};
  return {...window, state: 'partial', sources, cause_inferred: false,
    ordering: 'source_reported_utc_timestamps_not_causal_order', events: chronology.sort((a, b) => a.at.localeCompare(b.at))};
}

async function compareNodeRed(read, local) {
  const before = await local('expected_flows');
  if (!digest.test(before.sha256 ?? '')) return {state: 'not_comparable', reason: 'saved_configuration_unavailable'};
  const loaded = await read('nodered_admin_read', {
    view: 'runtime', operation_id: null, offset: 0, expected_sha256: null, node_id: null, field: null,
  });
  if (!digest.test(loaded?.sha256 ?? '') || loaded?.collection_error) {
    return {state: 'not_comparable', reason: 'loaded_revision_unavailable'};
  }
  const after = await local('expected_flows');
  if (before.sha256 !== after.sha256) return {state: 'not_comparable', reason: 'saved_configuration_changed_during_read'};
  return {state: before.sha256 === loaded.sha256 ? 'matched' : 'different', saved_sha256: before.sha256,
    loaded_sha256: loaded.sha256, runtime_observed_at: loaded.observed_at ?? null,
    saved_observed_at: after.observed_at ?? null, saved_source: 'mounted_saved_flows',
    runtime_source: 'nodered_admin_runtime', functional_execution_proven: false};
}

export function makeInfrastructureRoute(prior, audit, {diagnose, eventReceipt, clock = Date.now,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms))}) {
  async function local(view, arguments_) {
    try {
      const value = await diagnose(view, arguments_);
      return object(value) ? value : unavailable('diagnostics_source_invalid');
    } catch {
      return unavailable('diagnostics_broker_unavailable');
    }
  }
  return async (request, ...rest) => {
    if (request?.method === 'tools/list') {
      const response = await prior(request, ...rest);
      const listed = response?.result?.tools;
      if (Array.isArray(listed)) {
        for (const tool of tools) if (!listed.some(entry => entry.name === tool.name)) listed.push(structuredClone(tool));
        const log = listed.find(entry => entry.name === 'log_summary');
        if (Array.isArray(log?.inputSchema?.required)) {
          log.inputSchema.required = log.inputSchema.required.filter(key => key !== 'offset');
          if (log.inputSchema.properties?.offset) log.inputSchema.properties.offset.default = 0;
        }
      }
      return response;
    }
    const name = request?.params?.name;
    const args = request?.params?.arguments;
    if (request?.method !== 'tools/call') return prior(request, ...rest);
    if (name === 'log_summary' && object(args) && !Object.hasOwn(args, 'offset')) {
      return prior({...request, params: {...request.params, arguments: {...args, offset: 0}}}, ...rest);
    }
    if (name === 'maintenance_capabilities') {
      const response = await prior(request, ...rest);
      const result = response?.result?.structuredContent;
      const data = result?.evidence?.data;
      if (object(data) && Array.isArray(data.tool_names)) {
        data.tool_index_scope = 'broker_capability_summary';
        data.effective_catalogue_method = 'tools/list';
        response.result.content = [{type: 'text', text: JSON.stringify(result)}];
      }
      return response;
    }
    if (name === 'ha_history_read' && args?.entity_id === 'sensor.raspberry_pi_load_1m') {
      const response = await prior(request, ...rest);
      const result = response?.result?.structuredContent;
      if (!result?.interval_coverage || result.collection_error !== null || result.state === 'refused') return response;
      const {recorder} = await local('host');
      const observed = time(recorder?.observed_at);
      const oldest = time(recorder?.oldest_host_load_record_at);
      const elapsed = clock() - observed;
      if (elapsed >= 0 && elapsed <= 180000 && oldest <= time(result.window_end)) {
        Object.assign(result.interval_coverage, {oldest_retained_record_at: iso(oldest),
          oldest_retained_record_reason: 'indexed_host_load_recorder_metadata',
          oldest_retained_record_observed_at: iso(observed)});
        response.result.content = [{type: 'text', text: JSON.stringify(result)}];
      }
      return response;
    }
    if (!tools.some(tool => tool.name === name)) return prior(request, ...rest);
    const id = request.id;
    const now = clock();
    const incident = name === 'incident_timeline_read';
    const receipt = name === receiptTool;
    const status = name === statusTool;
    const window = incident && object(args) ? timelineWindow(args, now) : null;
    const simulation = args?.view === 'nodered_simulation';
    if (request.jsonrpc !== '2.0' || !(Number.isSafeInteger(id) || typeof id === 'string') ||
      !object(args) || args.host !== 'raspberry' || (status ? Object.keys(args).length !== 1 : incident
        ? Object.keys(args).length !== 3 || !window
        : receipt ? Object.keys(args).length !== 2 || typeof args.batch_id !== 'string' || !digest.test(args.batch_id)
        : !views.includes(args.view) || (simulation
          ? Object.keys(args).length !== 3 || !recorderSimulationCases.includes(args.scenario)
          : Object.keys(args).length !== 2))) {
      return {jsonrpc: '2.0', id: id ?? null, error: {code: -32602, message: 'observation_parameters_refused'}};
    }
    // failures (optional) receives a static code per source that could not be read.
    async function read(tool, arguments_ = {}, failures = null) {
      try {
        const {result} = await prior({jsonrpc: '2.0', id, method: 'tools/call',
          params: {name: tool, arguments: {host: 'raspberry', ...arguments_}}}, ...rest);
        if (!result?.isError && object(result?.structuredContent)) return result.structuredContent;
        const text = result?.content?.[0]?.text;
        if (failures) failures[tool] = result?.isError ? (typeof text === 'string' && code.test(text) ? text : 'tool_error')
          : 'no_structured_content';
        return null;
      } catch {
        if (failures) failures[tool] = 'call_failed';
        return null;
      }
    }
    let value;
    if (incident) value = await timeline(window, args.window_minutes, read, local);
    else if (status) value = await householdStatus(read, local, now, pause);
    else if (receipt) {
      try {
        value = await eventReceipt(args.batch_id);
      } catch {
        value = unavailable('exact_event_receipt_unavailable');
      }
      Object.assign(value, {assistant_processing: 'unknown', assistant_final_result: 'unknown'});
    }
    else if (simulation) value = simulateRecorderRepack(args.scenario);
    else if (args.view === 'nodered_comparison') value = await compareNodeRed(read, local);
    else if (args.view === 'backup_lineage') value = (await local('host')).backup_lineage ?? unavailable('backup_observation_missing');
    else if (args.view === 'scheduled_jobs') value = (await local('host')).scheduled_jobs ?? unavailable('schedule_evidence_missing');
    else if (args.view === 'storage_trends') {
      const observer = await local('host');
      const evidence = await read('host_diagnostics');
      const sd = evidence?.evidence?.sd_latency;
      value = {state: observer.swap_samples?.length || sd?.data?.length ? 'partial' : 'unknown',
        swap_used_bytes: observer.swap_samples ?? [], sd_latency: sd ?? unavailable('retained_sd_samples_unavailable'),
        coverage: ['bounded_swap_samples_since_observer_start', 'sd_latency_from_existing_guardian_history',
          'gaps_are_not_zero', 'independent_sample_clocks']};
    }
    else if (args.view === 'eap650') value = {state: 'unsupported', collection_error: 'no_authorized_passive_omada_source'};
    else value = await local(args.view);
    const observation_id = randomUUID();
    const result = {observed_at: iso(now), automatic_retry: false, ...value, observation_id};
    audit({tool: name, id: observation_id, success: !['unknown', 'not_comparable', 'unsupported'].includes(result.state)});
    return {jsonrpc: '2.0', id, result: {content: [{type: 'text', text: JSON.stringify(result)}], structuredContent: result}};
  };
}
