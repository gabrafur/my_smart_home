import {randomUUID} from 'node:crypto';
import net from 'node:net';
import {recorderSimulationCases, simulateRecorderRepack} from './recorder-dry-run.mjs';

const host = {type: 'string', enum: ['raspberry']};
const timestamp = {type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,6})?(?:Z|\\+00:00)$'};
const timePattern = new RegExp(timestamp.pattern);
const digest = /^[a-f0-9]{64}$/;
const receiptTool = 'events_delivery_receipt_read';
const views = ['host', 'host_pressure', 'scheduled_jobs', 'nodered_comparison', 'recorder_cycle', 'nodered_simulation',
  'backup_lineage', 'storage_trends', 'eap650', 'zigbee_network', 'automation_runs', 'mqtt_probe', 'flow_proofs', 'restore_linkage', 'location_reserve'];
const annotations = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false};
const tools = [
  {name: 'incident_timeline_read',
    description: 'Read one 15, 60 or 240 minute UTC window ending in the past day. Correlates retained Recorder starts, Node-RED log groups, Zigbee outage starts, host observations and backup receipts. Coverage is separate for each source. Time proximity cannot establish cause.',
    inputSchema: {type: 'object', additionalProperties: false, required: ['host', 'window_end', 'window_minutes'],
      properties: {host, window_end: timestamp, window_minutes: {type: 'integer', enum: [15, 60, 240]}}}, annotations},
  {name: 'infrastructure_read',
    description: 'Read sanitized host evidence including producer-owned memory pressure (PSI stalls, swap activity and OOM window, independent of swap occupancy), host_pressure (CPU, RAM and swap with 30 minutes of retained state intervals, producer limits, and explicit sample coverage), scheduled jobs, Node-RED configuration or passive flow proof, backup lineage, storage trends, EAP650 coverage or zigbee_network (Node-RED Zigbee network phase, last hourly path scan, open route incidents, coordinator firmware, last coordinator backup, adapter errors and Zigbee2MQTT log counts of the last 24h). automation_runs correlates the last persisted exterior-lighting operation (Node-RED context: operation, expected state, issue time) with the targets of the deployed flow and what Zigbee2MQTT logged per target (previous state, reported change, failed command), with a verdict per target (changed_state, already_expected, failed or insufficient_evidence), the reason and attribution status (a nearby change has no matching command receipt), the confirmation recorded by the flow and state changes of the last 24h outside the confirmation window; the flow records the trigger (sunset, sunrise or manual) since 05/12/2026 and a durable last-operation record survives the confirmation; flow_outcome says whether the flow concluded; since 05/12/2026 the flow also closes a per-lamp result once (flow_target_result: confirmed, failed at the radio with its cause, opposite state or no report per target; closed when every target answered, at the confirmation deadline or on the first start after a restart) without repeating commands. target_service.by_target and target_service.events expose Node-RED episodes and transitions, not delivery receipts. Optional target selects a single device service record in automation_runs. mqtt_probe is the latest isolated MQTT check (own broker user confined to its probe topics: connect, QoS 1 publish/subscribe round trip, and proof that a device topic is withheld from it), with freshness from the producer. flow_proofs applies the same proof model to the alarm, garage gate and Zigbee monitor flows: the last decision each flow persisted (alarm desired state, gate relay pulse, Zigbee outage and recovery) against the Recorder transitions of the security panel, the gate relay and the Zigbee2MQTT bridge in a short window around it, with a verdict per flow (confirmed, divergent, insufficient_evidence and the reason); the gate has no position sensor, so only the relay pulse is provable. restore_linkage compares the bundle fingerprint (sha256) of the latest protected offsite backup with the one the last isolated restore test used (covers_latest_backup, covers_an_older_bundle, bundle_unidentified or failed); an isolated file restore is not a full recovery. nodered_simulation requires a fixed synthetic Recorder scenario. location_reserve gives anonymous Companion App and iCloud position and report clocks, age, limits and eligibility, plus observed Node-RED decision records. No controls or network probes.',
    inputSchema: {type: 'object', additionalProperties: false, required: ['host', 'view'],
      properties: {host, view: {type: 'string', enum: views}, target: {type: 'string', pattern: '^[a-z0-9_]{1,64}$'}, scenario: {type: 'string', enum: recorderSimulationCases}}}, annotations},
  {name: receiptTool,
    description: 'Read the exact retained batch of the authenticated principal. Separates membership, webhook outcome and unknown assistant processing or result. No resend.',
    inputSchema: {type: 'object', additionalProperties: false, required: ['host', 'batch_id'],
      properties: {host, batch_id: {type: 'string', pattern: digest.source}}}, annotations},
];

// collector_recovery (stage 3, 05/12/2026): the fixed, root-side collector recovery broker owns the catalogue, the
// preconditions, the limits and the incident ledger; this route only validates the shape and forwards.
const recoveryTool = 'collector_recovery';
const RECOVERY_SOCKET = '/run/raspberry-mcp/collector-recovery.sock';
const collectors = ['mcp_snapshot', 'router', 'throttling', 'mqtt_probe', 'external_heartbeat'];
const operationId = /^[0-9a-f]{32}$/;
const recoveryShapes = {status: [], plan: ['collector'], apply: ['operation_id'], reconcile: ['operation_id']};
tools.push({name: recoveryTool,
  description: 'Fixed recovery of the read-only collectors that feed Eva and household status (mcp_snapshot, router, throttling, mqtt_probe; external_heartbeat is observed only) and the maintenance incident ledger. step=status lists each collector\'s evidence age against its stale limit, open and closed incidents (repeated detections count on one incident) and recorded operations. step=plan (collector) checks preconditions (stale evidence, open incident, unit not running, its timer active, memory floor, one attempt per incident, 3 per collector and 6 in total per 24h, 30 min apart) and returns a preview with an operation_id valid 15 min. step=apply (operation_id) re-checks, starts that collector\'s own oneshot unit once (as its timer does) and post-tests the producer\'s evidence. step=reconcile (operation_id) only observes: an operation whose outcome was not recorded stays outcome_unknown and blocks new attempts until fresh evidence settles it. No retries, other units, timer changes, devices or shell.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['host', 'step'],
    properties: {host, step: {type: 'string', enum: Object.keys(recoveryShapes)}, collector: {type: 'string', enum: collectors},
      operation_id: {type: 'string', pattern: operationId.source}}},
  annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false}});

export function invokeRecovery(arguments_, socket = RECOVERY_SOCKET) {
  return invokeSocket({name: recoveryTool, arguments: arguments_}, socket, 60000, 'collector_recovery');
}

const STATES_SOCKET = '/run/raspberry-mcp/ha-states.sock';
export function invokeFlowEvidence(anchors, socket = STATES_SOCKET) {
  return invokeSocket({name: 'ha_flow_evidence_read', arguments: {host: 'raspberry', anchors}}, socket, 20000, 'flow_evidence');
}

function invokeLocationEvidence() {
  return invokeSocket({name: 'ha_location_evidence_read', arguments: {host: 'raspberry'}}, STATES_SOCKET, 18000, 'location_evidence');
}

function invokeSocket(request, socket, deadline, label) {
  return new Promise((resolve, reject) => {
    let data = '', done = false;
    const c = net.createConnection({path: socket});
    const timer = setTimeout(() => finish(Error(`${label}_transport_deadline`)), deadline);
    const finish = (error, value) => { if (done) return; done = true; clearTimeout(timer); c.destroy(); error ? reject(error) : resolve(value); };
    c.on('connect', () => c.end(JSON.stringify(request) + '\n'));
    c.on('data', chunk => {
      data += chunk;
      if (data.length > 1048576) return finish(Error(`${label}_response_limit`));
      const end = data.indexOf('\n');
      if (end >= 0) { try { finish(null, JSON.parse(data.slice(0, end))); } catch { finish(Error(`${label}_invalid`)); } }
    });
    c.on('error', () => finish(Error(`${label}_unavailable`)));
    c.on('end', () => finish(Error(`${label}_closed`)));
  });
}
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
const THROTTLING_ENTITY = 'sensor.raspberry_pi_throttled_hex';
const THROTTLING_MASK = /^0x[0-9a-f]{1,8}$/i;
// Validity windows of raspberry_pi_health.py and maintenance_diagnostics.py, respectively.
const HA_THROTTLING_MAX_AGE_MS = 300000;
const DIAGNOSTIC_THROTTLING_MAX_AGE_MS = 120000;
const HOST_ENTITIES = [...HOST_METRICS.flatMap(m => [`binary_sensor.raspberry_pi_${m}_warning`,
  `binary_sensor.raspberry_pi_${m}_critical`]), THROTTLING_ENTITY];
const SERVICE_DEPENDENCIES = {homeassistant: ['host'], nodered: ['host', 'homeassistant', 'mosquitto'], mosquitto: ['host']};
const BRIDGE = 'binary_sensor.zigbee2mqtt_bridge_connection_state';
const BRIDGE_VERSION = 'sensor.zigbee2mqtt_bridge_version';
const ROUTER = {internet: 'sensor.roteador_internet', wifi_24ghz_channel: 'sensor.roteador_wi_fi_24_ghz_canal',
  wifi_5ghz_channel: 'sensor.roteador_wi_fi_5_ghz_canal', ports_with_link: 'sensor.roteador_portas_com_link',
  connected_clients: 'sensor.roteador_clientes_conectados'};
const TUYA = 'binary_sensor.tuya_devices';
const TUYA_PHASE = 'sensor.tuya_devices_state';
const HOST_HEALTH = 'sensor.raspberry_pi_health';
const BOARD_FAN = 'sensor.raspberry_pi_board_fan_status';
const MEMORY_PRESSURE = 'sensor.raspberry_pi_memory_pressure';
const MEMORY_PRESSURE_RULE = 'low_ram_sustained_psi_v1';
const STATUS_ENTITIES = [...HOST_ENTITIES, BRIDGE, BRIDGE_VERSION, ...Object.values(ROUTER), TUYA, HOST_HEALTH];
const statusDescriptor = {name: statusTool,
  description: 'Read per-component household status for host, board fan (tachometer RPM, requested cooling and retained demand observation), Home Assistant, Node-RED, MQTT, backups, assistant delivery, Zigbee, router, Tuya aggregate and collectors. Each component has state, reasons, source, observation age and dependencies. No device-level inference or actions.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['host'], properties: {host}}, annotations};
tools.push(statusDescriptor);

// Brokers report observed_at as an ISO string or as epoch seconds (ha_states_read).
const instant = at => typeof at === 'number' && Number.isFinite(at) ? at * 1000 : time(at);
const stampOf = at => Number.isFinite(instant(at)) ? iso(instant(at)) : null;
const age = (at, now) => Number.isFinite(instant(at)) ? Math.max(0, Math.round((now - instant(at)) / 1000)) : null;
const component = (name, fields) => ({component: name, state: 'unknown', reasons: [], certainty: 'low',
  source: null, observed_at: null, age_seconds: null, dependencies: [], ...fields});

// The isolated MQTT probe (own user confined to raspberry-mcp/probe/#) proves a publish/subscribe round trip.
// Its result and freshness (valid_until) are the producer's; a missing probe keeps the old container-only view.
function mosquittoProbe(base, probe) {
  if (!probe || !['observed', 'stale'].includes(probe.state)) return null;
  const facts = {probe_observed_at: probe.observed_at ?? null, round_trip_ms: probe.round_trip_ms ?? null, isolation: probe.isolation ?? null};
  if (probe.state === 'stale') return {...base, state: 'attention', certainty: 'medium', reasons: ['running_functional_probe_stale'], facts};
  if (probe.probe_result === 'ok') return {...base, state: 'ok', certainty: 'high', reasons: ['running_functional_probe_ok'], facts};
  if (probe.probe_result === 'failed') return {...base, state: 'critical', certainty: 'high',
    reasons: [`functional_probe_failed_at_${probe.failed_step ?? 'unknown'}`], facts};
  return {...base, state: 'attention', certainty: 'high', reasons: ['functional_probe_isolation_not_proven'], facts};
}

function serviceComponents(health, now, probe) {
  const listed = rows(health?.data);
  return Object.keys(SERVICE_DEPENDENCIES).map(service => {
    const row = listed.find(item => item?.service === service);
    const base = {source: 'service_health', observed_at: stampOf(health?.observed_at), age_seconds: age(health?.observed_at, now),
      dependencies: SERVICE_DEPENDENCIES[service]};
    if (!row) return component(service, {...base, reasons: [health ? 'service_not_listed' : 'service_health_unavailable']});
    if (row.state !== 'running') return component(service, {...base, state: 'critical', certainty: 'high', reasons: [`container_${row.state}`]});
    const probed = service === 'mosquitto' ? mosquittoProbe(base, probe) : null;
    if (probed) return component(service, probed);
    if (row.health === 'healthy') return component(service, {...base, state: 'ok', certainty: 'high', reasons: ['running_healthcheck_healthy']});
    if (row.health === 'not_configured') return component(service, {...base, state: 'ok', certainty: 'medium', reasons: ['running_without_healthcheck']});
    return component(service, {...base, state: 'attention', certainty: 'high', reasons: [`healthcheck_${row.health}`]});
  });
}

const freshClock = (observed, now, limit) => observed <= now && now - observed <= limit;

function throttlingCause(active) {
  if (active === null) return null;
  if (active & 8) return active & 1 ? 'thermal_and_undervoltage' : 'thermal';
  if (active & 1) return 'undervoltage';
  return active ? 'undetermined' : 'none';
}

function throttlingObservation(row, direct, now) {
  const attrs = row?.attributes;
  const haAt = time(row?.measured_at);
  const directAt = time(direct?.observed_at);
  const validHA = row?.available && row.age_basis === 'producer_collected_at' && attrs?.throttling_status === 'ok'
    && typeof row.state === 'string' && THROTTLING_MASK.test(row.state)
    && freshClock(haAt, now, HA_THROTTLING_MAX_AGE_MS);
  const directMask = direct?.data?.raw_mask;
  const validDirect = direct?.source === 'vcgencmd.get_throttled' && !direct.collection_error && direct.state !== 'stale'
    && Number.isSafeInteger(directMask) && directMask >= 0 && directMask <= 0xffffffff
    && freshClock(directAt, now, DIAGNOSTIC_THROTTLING_MAX_AGE_MS);
  const fromDirect = validDirect && (!validHA || directAt >= haAt);
  const currentHex = fromDirect ? `0x${directMask.toString(16)}` : validHA ? row.state : null;
  const savedAt = time(row?.last_observation?.measured_at);
  const saved = row?.last_observation?.value;
  const savedHex = typeof saved === 'string' && THROTTLING_MASK.test(saved) && !(savedAt > now) ? saved : null;
  const observed = fromDirect ? directAt : validHA ? haAt : savedHex === null ? NaN : savedAt;
  const active = currentHex === null ? null : Number.parseInt(currentHex, 16) & 15;
  const latestHex = currentHex ?? savedHex;
  return {
    throttled_hex: currentHex,
    throttling_source: fromDirect ? 'host_diagnostics_vcgencmd' : validHA ? 'home_assistant_raspberry_pi_metrics' : 'unavailable',
    throttling_observed_at: observed <= now ? iso(observed) : null,
    throttling_age_seconds: observed <= now ? Math.round((now - observed) / 1000) : null,
    throttling_active_flags: active,
    throttling_active_cause: throttlingCause(active),
    throttling_historical_flags: latestHex === null ? null : (Number.parseInt(latestHex, 16) >>> 16) & 15,
    throttling_last_observed_hex: latestHex,
  };
}

function hostComponent(states, diagnostics, pressure, now, diagnosticsFailure) {
  const byId = Object.fromEntries(rows(states?.entities).map(row => [row?.entity_id, row]));
  const reasons = [];
  let unknown = 0;
  let level = 0;
  const throttling = throttlingObservation(byId[THROTTLING_ENTITY], diagnostics?.evidence?.throttling, now);
  const throttlingObservable = throttling.throttling_active_flags !== null;
  const activePressureRule = pressure.producer_state !== null || hasMemoryPressureRule(byId);
  for (const metric of HOST_METRICS) {
    if (metric === 'hardware' && !throttlingObservable) continue;
    if (metric === 'swap' && activePressureRule) continue;
    for (const [severity, rank] of [['critical', 2], ['warning', 1]]) {
      const row = byId[`binary_sensor.raspberry_pi_${metric}_${severity}`];
      if (metric === 'hardware' && (row?.age_basis !== 'producer_collected_at'
        || !['on', 'off'].includes(row.state) || row.attributes?.reading_status !== 'ok'
        || !freshClock(time(row?.measured_at), now, HA_THROTTLING_MAX_AGE_MS))) {
        unknown += 1;
        continue;
      }
      if (!row?.available) unknown += 1;
      else if (row.state === 'on') { reasons.push(`${metric}_${severity}`); level = Math.max(level, rank); }
    }
  }
  const pressureIncomplete = activePressureRule && pressure.state !== 'observed';
  if (pressureIncomplete) reasons.push('memory_pressure_coverage_incomplete');
  if (activePressureRule && ['warning', 'critical'].includes(pressure.severity)) {
    level = Math.max(level, pressure.severity === 'critical' ? 2 : 1);
    reasons.push(`memory_pressure_${pressure.severity}`);
  }
  const memory = diagnostics?.evidence?.memory?.data;
  const filesystem = diagnostics?.evidence?.filesystem?.data;
  const temperature = diagnostics?.evidence?.temperature;
  const canonical = byId[HOST_HEALTH];
  const classification = canonical?.attributes?.classification_reason;
  const canonicalState = canonical?.available && ['normal', 'incomplete', 'warning', 'critical'].includes(canonical.state)
    ? canonical.state : null;
  const incomplete = canonical && (!canonicalState || canonicalState === 'incomplete' || classification === 'metrics_unavailable');
  if (incomplete) reasons.push('home_assistant_host_coverage_incomplete');
  else if (classification === 'thresholds' && ['warning', 'critical'].includes(canonicalState)) {
    level = Math.max(level, canonicalState === 'critical' ? 2 : 1);
    reasons.push(`home_assistant_host_${canonicalState}`);
  }
  const facts = {
    temperature_celsius: temperature?.data?.celsius ?? null,
    temperature_observed_at: stampOf(temperature?.observed_at),
    temperature_age_seconds: age(temperature?.observed_at, now),
    memory_available_bytes: memory?.MemAvailable ?? null, memory_total_bytes: memory?.MemTotal ?? null,
    swap_free_bytes: memory?.SwapFree ?? null, swap_total_bytes: memory?.SwapTotal ?? null,
    memory_pressure: pressure,
    filesystem_available_bytes: filesystem?.available_bytes ?? null, filesystem_total_bytes: filesystem?.total_bytes ?? null,
    ...throttling,
    canonical_health_state: canonicalState,
    canonical_collection_at: stampOf(canonical?.attributes?.collected_at),
    missing_sources: Array.isArray(canonical?.attributes?.missing_sources) ? canonical.attributes.missing_sources : null,
  };
  const read = states && states.state === 'observed';
  if (!read) reasons.push(`home_assistant_host_sensors_${states?.reason ?? states?.collection_error ?? 'unavailable'}`);
  else if (unknown) reasons.push(`host_sensors_unknown_${unknown}`);
  if (read && !throttlingObservable) reasons.push('throttling_not_observable');
  // Without host_diagnostics the facts are empty and only Home Assistant's sensors decide: say so.
  if (!diagnostics) reasons.push(`host_diagnostics_${diagnosticsFailure ?? 'unavailable'}`);
  const state = !read ? 'unknown' : level === 2 ? 'critical' : level === 1 ? 'attention'
    : unknown || incomplete || pressureIncomplete || !throttlingObservable ? 'unknown' : 'ok';
  if (state === 'ok') reasons.unshift('no_home_assistant_host_warning');
  return component('host', {state, reasons,
    certainty: !read ? 'low' : unknown || incomplete || pressureIncomplete || !throttlingObservable || !diagnostics ? 'medium' : 'high',
    source: 'home_assistant_raspberry_pi_warning_sensors+host_diagnostics', observed_at: stampOf(states?.observed_at),
    age_seconds: age(states?.observed_at, now), dependencies: [], facts,
    rule_owner: 'home_assistant_raspberry_pi_system_health_package'});
}

function boardFanComponent(evidence, now) {
  const row = rows(evidence?.entities).find(item => item?.entity_id === BOARD_FAN);
  const attrs = row?.attributes;
  const sourceTime = instant(attrs?.collected_at);
  const brokerTime = instant(evidence?.observed_at);
  const reference = Number.isFinite(brokerTime) ? Math.max(now, brokerTime) : now;
  const maxAge = knownCount(attrs?.max_age_seconds);
  const ageMs = reference - sourceTime;
  const stale = attrs?.freshness === 'stale' || Number.isFinite(sourceTime) && maxAge > 0 && ageMs > maxAge * 1000;
  const fresh = attrs?.freshness === 'fresh' && maxAge > 0 && maxAge <= 3600 && ageMs >= 0 && ageMs <= maxAge * 1000;
  const source = `ha_states_read.${BOARD_FAN}`;
  const producer = 'raspberry_board_fan_sysfs_collector';
  const status = ['idle', 'spinning', 'no_rpm_with_demand', 'sustained_no_rpm_with_demand'].includes(row?.state)
    ? row.state : 'unknown';
  const coverage = ['complete', 'partial', 'unavailable'].includes(attrs?.coverage) ? attrs.coverage : 'unavailable';
  const producerReason = code.test(attrs?.reason ?? '') ? attrs.reason : null;
  const fact = value => fresh ? knownCount(value) : null;
  const facts = {status: fresh ? status : 'unknown', coverage: fresh ? coverage : 'unavailable',
    producer_reason: producerReason, boot_at: stampOf(attrs?.boot_at), max_age_seconds: maxAge,
    rpm: fact(attrs?.rpm), pwm_raw: fact(attrs?.pwm_raw),
    cooling_state: fact(attrs?.cooling_state),
    recovery_pending: fresh && typeof attrs?.recovery_pending === 'boolean' ? attrs.recovery_pending : null,
    valid_samples: fact(attrs?.valid_samples), demand_without_rpm_seconds: fact(attrs?.demand_without_rpm_seconds)};
  const base = {source, rule_owner: producer, observed_at: stampOf(attrs?.collected_at),
    freshness: fresh ? 'fresh' : stale ? 'stale' : 'unknown',
    age_seconds: age(attrs?.collected_at, reference), dependencies: ['host', 'homeassistant'], facts};
  if (!fresh) return component('board_fan', {...base, reasons: [stale ? 'fan_sample_stale' : 'fan_sample_time_unavailable']});
  if (status === 'sustained_no_rpm_with_demand' && coverage === 'complete') {
    return component('board_fan', {...base, state: 'attention', certainty: 'high', reasons: ['fan_sustained_no_rpm_with_demand']});
  }
  if (facts.recovery_pending) return component('board_fan', {...base, state: 'attention', certainty: 'medium',
    reasons: ['fan_recovery_unconfirmed']});
  if (coverage === 'complete' && ['idle', 'spinning'].includes(status)) {
    return component('board_fan', {...base, state: 'ok', certainty: 'high', reasons: [`fan_${status}`]});
  }
  return component('board_fan', {...base, reasons: [status === 'no_rpm_with_demand'
    ? 'fan_demand_without_rpm_awaiting_confirmation' : 'fan_evidence_incomplete']});
}

function restoreReasons(linkage) {
  if (!linkage) return [];
  if (linkage.state !== 'observed') return [`restore_linkage_${linkage.collection_error ?? 'unknown'}`];
  return [linkage.linkage];
}

function backupComponent(name, part, now, linkage) {
  const evidence = part?.evidence;
  if (!evidence) return component(name, {source: 'backup_results', reasons: ['backup_evidence_unavailable'], dependencies: ['host']});
  const success = part.status === 'success';
  const fresh = evidence.state !== 'stale' && !evidence.collection_error;
  const restore = part.restoration?.evidence;
  // The restore test is informational: a stale or unidentified test never hides a fresh successful backup.
  return component(name, {state: !success ? 'attention' : fresh ? 'ok' : 'attention', certainty: 'high',
    reasons: [success ? 'last_result_success' : `last_result_${part.status ?? 'unknown'}_${part.reason ?? 'unknown'}`,
      fresh ? 'within_producer_cadence' : 'older_than_producer_cadence', ...restoreReasons(linkage)],
    source: `backup_results.${evidence.source}`, observed_at: evidence.observed_at ?? null, age_seconds: age(evidence.observed_at, now),
    dependencies: ['host', 'internet'],
    freshness: evidence.freshness ?? null,
    ...(restore ? {last_restore_test_at: restore.observed_at ?? null, last_restore_test_age_seconds: age(restore.observed_at, now)} : {}),
    ...(linkage?.state === 'observed' ? {restore_test_bundle: linkage.last_restore_test?.bundle_sha256 ?? null,
      latest_backup_bundle: linkage.latest_backup?.bundle_sha256 ?? null} : {})});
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
  // Roles (05/12/2026): Zigbee2MQTT already waits its passive timeout (25 h here) before marking a battery
  // end device offline, so a sleeping sensor stays online; offline battery devices are reported apart from
  // mains-powered ones and routers, never as a radio failure of a sleeping device.
  const role = item => item?.type === 'Router' ? 'routers' : item?.type === 'EndDevice'
    ? (item?.power === 'Battery' ? 'battery_end_devices' : item?.power ? 'mains_end_devices' : 'end_devices_unknown_power') : 'unknown_role';
  const roles = {};
  for (const item of items) {
    const r = roles[role(item)] ??= {total: 0, online: 0, offline: 0, unknown: 0, offline_devices: []};
    r.total += 1; r[['online', 'offline'].includes(item?.availability) ? item.availability : 'unknown'] += 1;
    if (item?.availability === 'offline' && r.offline_devices.length < 10) r.offline_devices.push(item.device);
  }
  const reasons = offline.length ? ['devices_offline', ...Object.entries(roles).filter(([, r]) => r.offline).map(([name]) =>
    name === 'battery_end_devices' ? 'battery_end_devices_silent_beyond_passive_timeout' : `${name}_offline`)]
    : complete ? ['no_device_offline'] : ['first_page_only'];
  return component('zigbee', {state: offline.length ? 'attention' : complete && !count('unknown') ? 'ok' : 'unknown',
    certainty: complete ? 'high' : 'medium', reasons,
    source: 'zigbee_devices_read', observed_at: zigbee.window_end ?? null, age_seconds: age(zigbee.window_end, now),
    dependencies: ['host', 'mosquitto'], devices: {total: zigbee.total ?? items.length, read: items.length,
      online: count('online'), offline: count('offline'), unknown: count('unknown')}, roles,
    availability_basis: 'zigbee2mqtt_availability_active_10min_passive_25h_sleeping_battery_devices_stay_online',
    offline_devices: offline});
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

const PRESSURE = {cpu: 'cpu_usage', memory: 'memory_usage', swap: 'swap_usage'};
const pressureId = metric => `sensor.raspberry_pi_${PRESSURE[metric]}`;
const pressureRuleId = (metric, level) => `binary_sensor.raspberry_pi_${metric}_${level}`;
const PRESSURE_IDS = Object.keys(PRESSURE).flatMap(metric => [pressureId(metric),
  pressureRuleId(metric, 'warning'), pressureRuleId(metric, 'critical')]);
const hasMemoryPressureRule = byId => ['warning', 'critical'].some(level =>
  byId[pressureRuleId('swap', level)]?.attributes?.rule_id === MEMORY_PRESSURE_RULE);

function percent(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value))) return null;
  const n = Number(value);
  return n >= 0 && n <= 100 ? n : null;
}

function memoryPressureObservation(evidence, now) {
  const row = entityMap(evidence)[MEMORY_PRESSURE];
  const attrs = row?.attributes;
  const nativeAt = time(attrs?.collected_at);
  const brokerAt = instant(evidence?.observed_at);
  const reference = Number.isFinite(brokerAt) ? Math.max(now, brokerAt) : now;
  const validTime = Number.isFinite(nativeAt) && nativeAt <= reference;
  const producerState = row?.available && ['observed', 'measuring', 'partial'].includes(row.state) ? row.state : null;
  const state = producerState && validTime ? producerState : 'unknown';
  const report = state === 'unknown' ? null : attrs;
  const rate = value => Number.isFinite(value) && value >= 0 ? value : null;
  const producerReason = typeof attrs?.reason === 'string' && code.test(attrs.reason) ? attrs.reason : null;
  return {state, producer_state: producerState, source: `ha_states_read.${MEMORY_PRESSURE}`,
    observed_at: validTime ? attrs.collected_at : null, age_seconds: validTime ? (reference - nativeAt) / 1000 : null,
    reported_at: stampOf(row?.reported_at),
    reason: producerState && !validTime ? 'producer_sample_time_unconfirmed' : producerReason ?? 'memory_pressure_source_unavailable',
    producer_reason: producerReason,
    rule_owner: 'home_assistant_raspberry_pi_system_health_package',
    severity: ['normal', 'warning', 'critical'].includes(report?.severity) ? report.severity : null,
    sample_count: knownCount(report?.sample_count), window_seconds: rate(report?.window_seconds),
    psi_some_percent: typeof report?.psi_some_percent === 'number' ? percent(report.psi_some_percent) : null,
    psi_full_percent: typeof report?.psi_full_percent === 'number' ? percent(report.psi_full_percent) : null,
    swap_in_kib_s: rate(report?.swap_in_kib_s), swap_out_kib_s: rate(report?.swap_out_kib_s),
    oom_kills_window: knownCount(report?.oom_kills_window),
    low_memory_mib: rate(report?.low_memory_mib), low_memory_percent: typeof report?.low_memory_percent === 'number' ? percent(report.low_memory_percent) : null};
}

function pressureMetric(metric, byId, history, now, informational) {
  const sensor = pressureId(metric);
  const row = byId[sensor];
  const value = row?.available && row.unit === '%' ? percent(row.state) : null;
  const transitions = rows(history?.transitions).map(entry => ({at: time(entry.at),
    value: entry.state === 'observed' ? percent(entry.value) : null}));
  const valid = transitions.filter(entry => Number.isFinite(entry.at) && entry.value !== null);
  const windowEnd = time(history?.window_end);
  const windowStart = time(history?.window_start);
  const complete = Boolean(windowEnd === now && windowStart === now - 1800000 &&
    history?.interval_coverage?.coverage_complete && !history.collection_error &&
    history.next_offset === null && transitions.length === history.total && valid.length === transitions.length && valid.length > 0);
  function rule(level) {
    const source = pressureRuleId(metric, level);
    const band = byId[source];
    const match = /^>= (\d{1,3}) % for (\d{1,3}) min$/.exec(band?.attributes?.threshold ?? '');
    const limit = match ? percent(match[1]) : null;
    const below = complete && limit !== null ? valid.findLastIndex(entry => entry.value < limit) : -1;
    const last = valid.at(-1);
    const sustained = complete && limit !== null && last.value >= limit ? valid[below + 1] : null;
    let longest = null;
    if (complete && limit !== null) {
      longest = 0;
      let started = null;
      for (const [index, entry] of valid.entries()) {
        if (entry.value < limit) {
          started = null;
          continue;
        }
        started ??= entry.at;
        longest = Math.max(longest, (valid[index + 1]?.at ?? windowEnd) - started);
      }
    }
    return {source: `ha_states_read.${source}`, expression: match ? band.attributes.threshold : null,
      limit_percent: limit, configured_on_seconds: match ? Number(match[2]) * 60 : null,
      distance_to_limit_percentage_points: value !== null && limit !== null ? Math.round((limit - value) * 100) / 100 : null,
      producer_state: band?.available && ['on', 'off'].includes(band.state) ? band.state : null,
      producer_last_changed_at: stampOf(band?.last_changed), producer_reported_at: stampOf(band?.reported_at),
      longest_recorded_above_seconds: longest === null ? null : Math.round(longest / 1000),
      recorded_above_seconds: sustained ? Math.round((windowEnd - sustained.at) / 1000) : null,
      recorded_duration_basis: sustained ? (below < 0 ? 'at_least_since_window_start' : 'recorder_state_interval') : null};
  }
  return {metric, source: `ha_states_read.${sensor}`, value, unit: '%', observed_at: value === null ? null : stampOf(row.measured_at),
    age_seconds: value === null ? null : age(row.measured_at, now), age_basis: row?.age_basis ?? null,
    window: {source: 'ha_history_read.home_assistant.recorder', start: history?.window_start ?? null, end: history?.window_end ?? null,
      coverage: complete ? 'retained_state_intervals' : valid.length ? 'partial' : 'insufficient', valid_records: valid.length,
      observed_peak_percent: valid.length ? Math.max(...valid.map(entry => entry.value)) : null,
      net_change_percentage_points: complete && valid.length > 1 ? Math.round((valid.at(-1).value - valid[0].value) * 100) / 100 : null,
      sample_cadence_proven: false},
    ...(informational ? {interpretation: 'swap_occupancy_informational', warning: null, critical: null}
      : {warning: rule('warning'), critical: rule('critical')})};
}

async function hostPressure(read, now) {
  const states = await read('ha_states_read', {entity_ids: PRESSURE_IDS});
  const byId = entityMap(states);
  const pressure = memoryPressureObservation(await read('ha_states_read', {entity_id: MEMORY_PRESSURE}), now);
  const currentRule = pressure.producer_state !== null || hasMemoryPressureRule(byId);
  const window_end = iso(now);
  const metrics = [];
  for (const metric of Object.keys(PRESSURE)) {
    const history = await read('ha_history_read', {entity_id: pressureId(metric), window_minutes: 30, window_end, page_size: 100});
    metrics.push(pressureMetric(metric, byId, history, now, metric === 'swap' && currentRule));
  }
  return {state: metrics.every(item => item.value === null) && pressure.state === 'unknown' ? 'unknown' : 'partial',
    metrics, memory_pressure: pressure,
    coverage: ['home_assistant_thresholds_only', 'retained_states_not_sample_uptime', 'no_alert_or_recovery_inferred',
      'filesystem_trends_use_storage_health_current_media_epoch']};
}

function tuyaComponent(states, phaseStates, now) {
  const row = entityMap(states)[TUYA];
  const attrs = row?.attributes;
  const checkedAt = stampOf(attrs?.checked_at);
  const measuredAt = stampOf(row?.measured_at);
  const phaseRow = entityMap(phaseStates)[TUYA_PHASE];
  const phaseMatches = checkedAt && stampOf(phaseRow?.attributes?.checked_at) === checkedAt;
  const phase = phaseMatches && phaseRow?.available && ['online', 'offline', 'checking', 'recovering'].includes(phaseRow.state)
    ? phaseRow.state : null;
  const monitored = knownCount(attrs?.monitored_device_count);
  const offline = knownCount(attrs?.offline_device_count);
  const confirmed = knownCount(attrs?.confirmed_offline_device_count);
  const countsValid = monitored > 0 && offline !== null && offline <= monitored && confirmed !== null && confirmed <= monitored;
  const aggregateAt = row?.available && row.state === 'off' && measuredAt && time(row.last_changed) <= time(measuredAt)
    ? stampOf(row.last_changed) : null;
  const base = {source: `ha_states_read.${TUYA}`, phase_source: `ha_states_read.${TUYA_PHASE}`,
    dependencies: ['homeassistant', 'nodered', 'mosquitto'],
    observed_at: checkedAt, age_seconds: age(checkedAt, now), rule_owner: 'nodered_monitoramento_tuya',
    freshness: 'producer_expiry_not_published',
    facts: {aggregate_state: row?.available && ['on', 'off'].includes(row.state) ? row.state : null,
      phase, ha_measured_at: measuredAt, ha_measurement_age_seconds: age(measuredAt, now),
      aggregate_off_since: aggregateAt, aggregate_off_age_seconds: age(aggregateAt, now),
      onset_basis: aggregateAt ? 'home_assistant_binary_state_change_only' : null,
      monitored_device_count: countsValid ? monitored : null, offline_device_count: countsValid ? offline : null,
      confirmed_offline_device_count: countsValid ? confirmed : null,
      failure_confirmation_s: knownCount(attrs?.failure_confirmation_s), recovery_confirmation_s: knownCount(attrs?.recovery_confirmation_s),
      coverage: countsValid ? 'enabled_tuya_and_localtuya_devices_with_monitorable_entities' : 'aggregate_only_or_unavailable'}};
  if (!row?.available) return component('tuya', {...base, reasons: ['tuya_state_unavailable']});
  if (phase === 'checking') return component('tuya', {...base, reasons: ['tuya_collection_or_confirmation_pending']});
  if (!checkedAt || !measuredAt || time(checkedAt) > now || !countsValid) {
    return component('tuya', {...base, reasons: ['tuya_producer_evidence_incomplete']});
  }
  if (row.state === 'off' && phase === 'offline' && confirmed > 0) {
    return component('tuya', {...base, state: 'attention', certainty: 'medium', reasons: ['tuya_confirmed_offline_devices_in_last_check']});
  }
  if (row.state === 'off' && phase === 'recovering') {
    return component('tuya', {...base, state: 'attention', certainty: 'medium', reasons: ['tuya_recovery_pending']});
  }
  // The retained producer publishes its own check time and phase but no expiry. Even an online row does not
  // attest current health or close a previous incident. Leave freshness and overall state unconfirmed.
  return component('tuya', {...base, reasons: [row.state === 'on' && phase === 'online' && offline === 0 && confirmed === 0
    ? 'tuya_last_check_online_freshness_unclassified' : 'tuya_aggregate_phase_unconfirmed']});
}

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
// Collector freshness and the incident ledger come from the collector recovery broker (its stale limits, not ours).
function collectorsComponent(ledger, now) {
  const base = {source: 'collector_recovery_ledger', dependencies: ['host']};
  if (!object(ledger) || ledger.state !== 'observed' || !Array.isArray(ledger.collectors)) {
    return component('collectors', {...base, reasons: [ledger?.reason ?? 'collector_ledger_unavailable']});
  }
  const reasons = [];
  for (const c of ledger.collectors) {
    if (['stale', 'failing'].includes(c.evidence?.state)) reasons.push(`${c.collector}_${c.evidence.state}`);
    else if (c.evidence?.state !== 'fresh') reasons.push(`${c.collector}_unknown`);
  }
  const blocked = rows(ledger.operations).filter(o => ['outcome_unknown', 'not_recovered', 'running_post_test_pending'].includes(o.status)
    && rows(ledger.incidents).some(i => i.incident_id === o.incident_id && i.state === 'open'));
  for (const o of blocked) reasons.push(`${o.collector}_operation_${o.status}`);
  const open = rows(ledger.incidents).filter(i => i.state === 'open');
  return component('collectors', {...base, state: reasons.length ? 'attention' : 'ok', certainty: 'high', reasons,
    observed_at: stampOf(ledger.observed_at), age_seconds: age(ledger.observed_at, now),
    open_incidents: open.map(i => ({incident_id: i.incident_id, collector: i.collector, opened_at: i.opened_at,
      detections: i.detections, reason: i.reason}))});
}

async function householdStatus(read, local, now, pause, recover, clock) {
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
  const tuyaPhase = await read('ha_states_read', {entity_id: TUYA_PHASE});
  const fan = await read('ha_states_read', {entity_id: BOARD_FAN});
  const pressure = memoryPressureObservation(await read('ha_states_read', {entity_id: MEMORY_PRESSURE}), now);
  const backups = await source('backup_results');
  const events = await source('events_status');
  const zigbee = await source('zigbee_devices_read', {view: 'devices', page_size: 50});
  const network = await local('zigbee_network');
  const mqtt = await local('mqtt_probe');
  const linkage = await local('restore_linkage');
  let ledger;
  try {
    const reply = await recover({host: 'raspberry', step: 'status'});
    ledger = reply?.ok ? reply.result : {reason: typeof reply?.error === 'string' && code.test(reply.error) ? reply.error : 'collector_ledger_unavailable'};
  } catch {
    ledger = {reason: 'collector_ledger_unavailable'};
  }
  const components = [hostComponent(states, diagnostics, pressure, clock(), failed.host_diagnostics), boardFanComponent(fan, now),
    ...serviceComponents(health, now, mqtt),
    backupComponent('git_backup', backups?.data?.git, now), backupComponent('offsite_backup', backups?.data?.offsite, now, linkage),
    eventsComponent(events, now), zigbee2mqttComponent(states, network, now), coordinatorComponent(network, now),
    zigbeeComponent(zigbee, now), zigbeeRoutersComponent(zigbee, now), routerComponent(states, now),
    tuyaComponent(states, tuyaPhase, now), collectorsComponent(ledger, now)];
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

// flow_proofs: the flow's persisted decision vs. the Recorder (security panel, gate relay, Zigbee2MQTT bridge).
const ARMED = ['armed_home', 'armed_away', 'armed_night', 'armed_vacation', 'armed_custom_bypass'];
function stateAt(rows, at) {
  let current = null;
  for (const row of rows) if (row.ts <= at) current = row.state;
  return current;
}
function verdict(base, value, reason, extra = {}) { return {...base, verdict: value, reason, ...extra}; }

export function proveFlows(records, evidence, now) {
  const flows = object(records?.flows) ? records.flows : {};
  const ev = object(evidence?.evidence) ? evidence.evidence : {};
  const windowOf = name => object(ev[name]) ? ev[name] : null;
  const missing = name => evidence?.state !== 'observed' ? 'recorder_evidence_unavailable'
    : windowOf(name)?.collection_error ?? (windowOf(name)?.state === 'empty' ? 'no_retained_transition_in_window' : null);
  const out = [];
  const alarm = flows.alarm;
  {
    const base = {flow: 'alarm', flow_tab: 'alarme_casa', recorded: object(alarm) ? {desired: alarm.desired, decided_at: alarm.decided_at, source: alarm.source} : null,
      observed_entity_role: 'security_panel'};
    if (alarm?.state !== 'observed') out.push(verdict(base, 'insufficient_evidence', alarm?.collection_error ?? 'flow_record_missing'));
    else if (missing('alarm')) out.push(verdict(base, 'insufficient_evidence', missing('alarm')));
    else {
      const rows = windowOf('alarm').transitions;
      const wanted = alarm.desired === 'arm' ? state => ARMED.includes(state) : state => state === 'disarmed';
      const reached = rows.find(r => r.ts >= alarm.decided_ts - 5 && wanted(r.state));
      const before = stateAt(rows, alarm.decided_ts);
      const last = rows.at(-1)?.state;
      const closed = now - alarm.decided_ts >= 900;
      const transitions = rows.map(r => ({at: r.at, state: r.state}));
      if (wanted(last)) out.push(verdict(base, 'confirmed', reached && !wanted(before) ? 'panel_reached_desired_state_after_decision'
        : 'panel_already_in_desired_state', {panel_state_at: reached?.at ?? null, transitions}));
      else if (reached) out.push(verdict(base, 'confirmed', 'panel_reached_desired_state_then_changed_not_attributed', {panel_state_at: reached.at, transitions}));
      else if (closed && last && !['withheld', 'unknown', 'unavailable'].includes(last)) out.push(verdict(base, 'divergent', 'panel_not_in_desired_state_15min_after_decision', {transitions}));
      else out.push(verdict(base, 'insufficient_evidence', closed ? 'panel_state_not_observable' : 'decision_younger_than_15min', {transitions}));
    }
  }
  const gate = flows.garage_gate;
  {
    const base = {flow: 'garage_gate', flow_tab: 'garagem', recorded: object(gate) ? {last_pulse_at: gate.last_pulse_at,
      relay_reported_state: gate.relay_reported_state, relay_reported_at: gate.relay_reported_at} : null,
      observed_entity_role: 'garage_gate_relay', gate_position: 'not_observable_no_position_sensor'};
    if (gate?.state !== 'observed') out.push(verdict(base, 'insufficient_evidence', gate?.collection_error ?? 'flow_record_missing'));
    else if (missing('garage_relay')) out.push(verdict(base, 'insufficient_evidence', missing('garage_relay')));
    else {
      const rows = windowOf('garage_relay').transitions;
      const on = rows.find(r => r.ts >= gate.pulse_ts - 2 && r.ts <= gate.pulse_ts + 10 && r.state === 'on');
      const off = on && rows.find(r => r.ts > on.ts && r.state === 'off');
      const transitions = rows.map(r => ({at: r.at, state: r.state}));
      if (on && off) out.push(verdict(base, 'confirmed', 'relay_closed_and_reopened_after_pulse', {relay_on_at: on.at, relay_off_at: off.at, transitions}));
      else if (on) out.push(verdict(base, 'divergent', 'relay_closed_but_not_reopened_in_window', {relay_on_at: on.at, transitions}));
      else out.push(verdict(base, 'insufficient_evidence', 'relay_transition_not_retained_near_pulse', {transitions}));
    }
  }
  const zigbee = flows.zigbee_monitor;
  {
    const base = {flow: 'zigbee_monitor', flow_tab: 'monitoramento_zigbee', recorded: object(zigbee) ? {phase: zigbee.phase,
      incident_open: zigbee.incident_open, last_outage_at: zigbee.last_outage_at, last_recovery_at: zigbee.last_recovery_at,
      last_outage_duration_s: zigbee.last_outage_duration_s, last_notification_at: zigbee.last_notification_at} : null,
      observed_entity_role: 'zigbee2mqtt_bridge', notification_delivery: 'flow_record_only_not_delivery_proof'};
    if (zigbee?.state !== 'observed' || !zigbee.outage_ts) out.push(verdict(base, 'insufficient_evidence', zigbee?.collection_error ?? 'no_outage_recorded'));
    else if (missing('zigbee_outage')) out.push(verdict(base, 'insufficient_evidence', missing('zigbee_outage')));
    else {
      const down = windowOf('zigbee_outage').transitions.find(r => r.ts >= zigbee.outage_ts - 900 && r.ts <= zigbee.outage_ts + 120 && ['off', 'unavailable'].includes(r.state));
      const upRows = windowOf('zigbee_recovery')?.transitions ?? [];
      // The return must follow the disconnection: in a short outage the recovery window also holds the 'on' from before it.
      const up = zigbee.recovery_ts && down ? upRows.find(r => r.ts > down.ts && r.ts >= zigbee.recovery_ts - 900
        && r.ts <= zigbee.recovery_ts + 120 && r.state === 'on') : null;
      if (down && (up || !zigbee.recovery_ts)) out.push(verdict(base, 'confirmed', zigbee.recovery_ts ? 'bridge_outage_and_recovery_match_flow' : 'bridge_outage_matches_open_incident', {bridge_down_at: down.at, bridge_up_at: up?.at ?? null}));
      else if (down) out.push(verdict(base, 'insufficient_evidence', 'bridge_recovery_after_outage_not_retained_near_flow_recovery', {bridge_down_at: down.at}));
      else out.push(verdict(base, 'divergent', 'flow_recorded_outage_without_bridge_disconnection', {}));
    }
  }
  return {state: 'observed', proofs: out, coverage: ['persisted_flow_decision_vs_recorder', 'fixed_entities_short_windows',
    'gate_position_not_observable', 'notification_delivery_not_proven', 'time_proximity_is_not_causation']};
}

async function recoveryCall(request, recover, audit) {
  const {id} = request;
  const args = request.params?.arguments;
  const shape = object(args) ? recoveryShapes[args.step] : undefined;
  if (request.jsonrpc !== '2.0' || !(Number.isSafeInteger(id) || typeof id === 'string') || !shape || args.host !== 'raspberry'
    || Object.keys(args).sort().join() !== ['host', 'step', ...shape].sort().join()
    || (shape.includes('collector') && !collectors.includes(args.collector))
    || (shape.includes('operation_id') && (typeof args.operation_id !== 'string' || !operationId.test(args.operation_id)))) {
    return {jsonrpc: '2.0', id: id ?? null, error: {code: -32602, message: 'collector_recovery_parameters_refused'}};
  }
  let reply;
  try {
    reply = await recover(args);
  } catch (error) {
    reply = {ok: false, error: code.test(error?.message) ? error.message : 'collector_recovery_unavailable'};
  }
  try { audit({tool: recoveryTool, step: args.step, outcome: reply?.ok ? 'ok' : 'refused'}); } catch { /* audit is best effort */ }
  if (!reply?.ok || !object(reply.result)) {
    const reason = typeof reply?.error === 'string' && code.test(reply.error) ? reply.error : 'collector_recovery_unavailable';
    return {jsonrpc: '2.0', id, result: {isError: true, content: [{type: 'text', text: reason}], structuredContent: {state: 'refused', reason}}};
  }
  return {jsonrpc: '2.0', id, result: {content: [{type: 'text', text: JSON.stringify(reply.result)}], structuredContent: reply.result}};
}

export function makeInfrastructureRoute(prior, audit, {diagnose, eventReceipt, clock = Date.now,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)), recover = invokeRecovery, flowEvidence = invokeFlowEvidence,
  locationEvidence = invokeLocationEvidence}) {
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
    if (name === recoveryTool) return recoveryCall(request, recover, audit);
    if (!tools.some(tool => tool.name === name)) return prior(request, ...rest);
    const id = request.id;
    const now = clock();
    const incident = name === 'incident_timeline_read';
    const receipt = name === receiptTool;
    const status = name === statusTool;
    const window = incident && object(args) ? timelineWindow(args, now) : null;
    const targetQuery = args?.view === 'automation_runs' && Object.hasOwn(args, 'target');
    const simulation = args?.view === 'nodered_simulation';
    if (request.jsonrpc !== '2.0' || !(Number.isSafeInteger(id) || typeof id === 'string') ||
      !object(args) || args.host !== 'raspberry' || (status ? Object.keys(args).length !== 1 : incident
        ? Object.keys(args).length !== 3 || !window
        : receipt ? Object.keys(args).length !== 2 || typeof args.batch_id !== 'string' || !digest.test(args.batch_id)
        : !views.includes(args.view) || (simulation
          ? Object.keys(args).length !== 3 || !recorderSimulationCases.includes(args.scenario)
          : targetQuery ? Object.keys(args).length !== 3 || typeof args.target !== 'string' || !/^[a-z0-9_]{1,64}$/.test(args.target)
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
    else if (status) value = await householdStatus(read, local, now, pause, recover, clock);
    else if (receipt) {
      try {
        value = await eventReceipt(args.batch_id);
      } catch {
        value = unavailable('exact_event_receipt_unavailable');
      }
      Object.assign(value, {assistant_processing: 'unknown', assistant_final_result: 'unknown'});
    }
    else if (args.view === 'host_pressure') value = await hostPressure(read, now);
    else if (args.view === 'host') {
      const observer = await local('host');
      const pressure = await read('ha_states_read', {entity_id: MEMORY_PRESSURE});
      value = {...observer, memory_pressure: memoryPressureObservation(pressure, now)};
    }
    else if (simulation) value = simulateRecorderRepack(args.scenario);
    else if (args.view === 'nodered_comparison') value = await compareNodeRed(read, local);
    else if (args.view === 'location_reserve') {
      const [records, evidence] = await Promise.all([local('location_decision_records'),
        Promise.resolve().then(locationEvidence).catch(() => null)]);
      const haState = ['observed', 'partial', 'unknown'].includes(evidence?.state) ? evidence.state : 'unknown';
      const roles = Object.fromEntries(['resident_primary', 'resident_secondary'].map(role => [role, {
        sources: evidence?.roles?.[role]?.sources ?? Object.fromEntries(['companion_app', 'icloud'].map(source => [source, {
          availability: 'unknown', location_observed_at: null, position_time_basis: 'unknown', source_reported_at: null,
          position_age_seconds: null, source_report_age_seconds: null, position_limit_seconds: null,
          source_report_limit_seconds: null, eligibility: 'unknown', eligibility_reason: 'ha_evidence_unavailable',
        }])),
        decision: evidence?.roles?.[role]?.decision ?? {evidence: 'unknown', selected_source: 'unknown',
          reported_at: null, location_observed_at: null, valid_position_at_publication: null,
          gps_position_published: null, reason: 'ha_evidence_unavailable'},
        last_persisted_decision: records.roles?.[role] ?? {evidence: 'unknown', selected_source: 'unknown',
          decided_at: null, location_observed_at: null, reason: 'nodered_decision_evidence_unavailable'},
      }]));
      const state = haState === 'observed' && records.state === 'observed' ? 'observed' :
        haState === 'unknown' && !['observed', 'partial'].includes(records.state) ? 'unknown' : 'partial';
      value = {state, collection_error: state === 'observed' ? null : 'location_evidence_incomplete',
        ha_observed_at: evidence?.observed_at ?? null, nodered_context_read_at: records.observed_at ?? null,
        roles, coverage: ['ha_live_projection_and_nodered_persistent_context',
          'publication_and_persisted_decision_are_independent_records', 'source_eligibility_is_diagnostic',
          'no_provider_refresh_or_authentication']};
    }
    else if (args.view === 'flow_proofs') {
      const records = await local('critical_flow_records');
      const flows = object(records.flows) ? records.flows : {};
      const anchors = {};
      if (Number.isFinite(flows.alarm?.decided_ts)) anchors.alarm = flows.alarm.decided_ts;
      if (Number.isFinite(flows.garage_gate?.pulse_ts)) anchors.garage_relay = flows.garage_gate.pulse_ts;
      if (Number.isFinite(flows.zigbee_monitor?.outage_ts)) anchors.zigbee_outage = flows.zigbee_monitor.outage_ts;
      if (Number.isFinite(flows.zigbee_monitor?.recovery_ts)) anchors.zigbee_recovery = flows.zigbee_monitor.recovery_ts;
      const recent = Object.fromEntries(Object.entries(anchors).filter(([, at]) => at >= now / 1000 - 7 * 86400 + 60));
      let evidence = {state: 'observed', evidence: {}};
      if (Object.keys(recent).length) {
        try { evidence = await flowEvidence(recent); } catch { evidence = {state: 'unavailable'}; }
      }
      if (object(evidence.evidence)) for (const name of Object.keys(anchors)) if (!recent[name]) {
        evidence.evidence[name] = {state: 'empty', collection_error: 'decision_older_than_recorder_window_7d', transitions: []};
      }
      value = {...proveFlows(records, evidence, now / 1000), records_source: records.state ?? 'unknown', recorder_source: evidence.state ?? 'unknown',
        // One record per vehicle remote-command attempt (Node-RED and HA evidence, result, notice state); records only.
        vehicle_remote_command: object(flows.vehicle_remote_command) ? flows.vehicle_remote_command
          : {state: 'unknown', collection_error: 'flow_record_missing'}};
    }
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
    else if (targetQuery) {
      const service = (await local('automation_runs')).target_service;
      const target = args.target;
      value = service?.by_target && Object.hasOwn(service.by_target, target)
        ? {state: 'observed', target, source: service.source, service: service.by_target[target],
          events: service.events.filter(event => event.device === target), delivery: service.delivery}
        : unavailable('lighting_target_record_unavailable');
    }
    else value = await local(args.view);
    const observation_id = randomUUID();
    const result = {observed_at: iso(now), automatic_retry: false, ...value, observation_id};
    audit({tool: name, id: observation_id, success: !['unknown', 'not_comparable', 'unsupported'].includes(result.state)});
    return {jsonrpc: '2.0', id, result: {content: [{type: 'text', text: JSON.stringify(result)}], structuredContent: result}};
  };
}
