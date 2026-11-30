import {randomUUID} from 'node:crypto';
import {recorderSimulationCases, simulateRecorderRepack} from './recorder-dry-run.mjs';

const host = {type: 'string', enum: ['raspberry']};
const timestamp = {type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,6})?(?:Z|\\+00:00)$'};
const timePattern = new RegExp(timestamp.pattern);
const digest = /^[a-f0-9]{64}$/;
const receiptTool = 'events_delivery_receipt_read';
const views = ['host', 'scheduled_jobs', 'nodered_comparison', 'recorder_cycle', 'nodered_simulation',
  'backup_lineage', 'storage_trends', 'eap650'];
const annotations = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false};
const tools = [
  {name: 'incident_timeline_read',
    description: 'Read one 15, 60 or 240 minute UTC window ending in the past day. Correlates retained Recorder starts, Node-RED log groups, Zigbee outage starts, host observations and backup receipts. Coverage is separate for each source. Time proximity cannot establish cause.',
    inputSchema: {type: 'object', additionalProperties: false, required: ['host', 'window_end', 'window_minutes'],
      properties: {host, window_end: timestamp, window_minutes: {type: 'integer', enum: [15, 60, 240]}}}, annotations},
  {name: 'infrastructure_read',
    description: 'Read sanitized host evidence, scheduled jobs, Node-RED configuration or passive flow proof, backup lineage, storage trends or EAP650 coverage. nodered_simulation requires a fixed synthetic Recorder scenario. No controls or network probes.',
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

export function makeInfrastructureRoute(prior, audit, {diagnose, eventReceipt, clock = Date.now}) {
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
    const window = incident && object(args) ? timelineWindow(args, now) : null;
    const simulation = args?.view === 'nodered_simulation';
    if (request.jsonrpc !== '2.0' || !(Number.isSafeInteger(id) || typeof id === 'string') ||
      !object(args) || args.host !== 'raspberry' || (incident
        ? Object.keys(args).length !== 3 || !window
        : receipt ? Object.keys(args).length !== 2 || typeof args.batch_id !== 'string' || !digest.test(args.batch_id)
        : !views.includes(args.view) || (simulation
          ? Object.keys(args).length !== 3 || !recorderSimulationCases.includes(args.scenario)
          : Object.keys(args).length !== 2))) {
      return {jsonrpc: '2.0', id: id ?? null, error: {code: -32602, message: 'observation_parameters_refused'}};
    }
    async function read(tool, arguments_ = {}) {
      try {
        const {result} = await prior({jsonrpc: '2.0', id, method: 'tools/call',
          params: {name: tool, arguments: {host: 'raspberry', ...arguments_}}}, ...rest);
        return !result?.isError && object(result?.structuredContent) ? result.structuredContent : null;
      } catch {
        return null;
      }
    }
    let value;
    if (incident) value = await timeline(window, args.window_minutes, read, local);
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
