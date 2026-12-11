import {createHash, randomUUID} from 'node:crypto';
import {closeSync, constants, fstatSync, openSync, readSync} from 'node:fs';

const toolName = 'codex_task_find_incident';
const digest = {type: 'string', pattern: '^[a-f0-9]{64}$'};
const properties = {host: {type: 'string', enum: ['raspberry']}, object_id: digest, revision: digest};
const descriptor = {
  name: toolName,
  description: 'Look up an exact incident object and revision in the Raspberry project task receipts, including retained history. A related task is for another revision of the same authenticated object. No daemon call, resume or send.',
  inputSchema: {type: 'object', properties, required: Object.keys(properties), additionalProperties: false},
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
};

const classifications = {
  invalid_request: ['invalid_parameters', 'invalid_task_identifier', 'invalid_task_kind',
    'invalid_operation_id', 'invalid_incident_identifier', 'task_request_byte_limit',
    'nodered_admin_parameters_refused'],
  access_denied: ['thread_out_of_scope', 'task_scope_refused', 'target_not_allowed',
    'control_lease_expired', 'control_observation_refused', 'control_scope_changed',
    'codex_control_disabled', 'task_identity_refused', 'control_identity_refused',
    'nodered_admin_identity_refused', 'nodered_admin_disabled'],
  unavailable: ['control_socket_changed', 'control_peer_changed', 'task_coordinator_busy',
    'metadata_closed_response_required', 'metadata_dependencies_changed_after_peer_start',
    'backend_ip_not_local_in_pinned_namespace', 'runtime_core_or_settings_drift',
    'isolated_core_context_review_incomplete', 'shared_lock_identity_changed',
    'nodered_admin_transport_unconfirmed', 'local_changes_detected', 'file_not_supported'],
};
const states = new Map(Object.entries(classifications).flatMap(([state, reasons]) =>
  reasons.map(reason => [reason, state])));
const observationTools = new Set([
  toolName, 'codex_task_status', 'codex_thread_read', 'codex_thread_status',
  'nodered_admin_read', 'project_read',
]);
const plainObject = value => value !== null && typeof value === 'object'
  && Object.getPrototypeOf(value) === Object.prototype;

const dashboardReceipt = new URL('./system-dashboard-projection.json', import.meta.url);
const dashboardReceiptSha = 'f78be3370c141a3a843eeacd6d9c184c0d19d0a69b96a8a7df56325638d82516';
const maxDashboardReceiptBytes = 65536;
const dashboardPageChars = 4000;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const dashboardEntries = new Map([['saude', 'Saúde'], ['servidor', 'Servidor']].map(([view, label]) => {
  const file_id = sha256(`system-dashboard:${dashboardReceiptSha}:${view}`).slice(0, 32);
  return [file_id, {view, entry: {file_id, path: `homeassistant/dashboards/sistema.${view}.projection.json`,
    label, virtual: true, read_only: true}}];
}));

function readDashboardReceipt() {
  let descriptor;
  try {
    descriptor = openSync(dashboardReceipt, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.uid !== 0 || stat.gid !== 0 || (stat.mode & 0o7777) !== 0o644
        || stat.nlink !== 1 || stat.size < 1 || stat.size > maxDashboardReceiptBytes) return null;
    const raw = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < raw.length) {
      const count = readSync(descriptor, raw, offset, raw.length - offset, null);
      if (!count) break;
      offset += count;
    }
    return offset === stat.size ? raw.subarray(0, offset) : null;
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function verifiedDashboard(readReceipt) {
  const raw = readReceipt();
  return Buffer.isBuffer(raw) && raw.length <= maxDashboardReceiptBytes && sha256(raw) === dashboardReceiptSha
    ? JSON.parse(raw.toString('utf8')) : null;
}

function dashboardResponse(receipt, target, offset) {
  const text = JSON.stringify(receipt.views[target.view]);
  // Preserve the broker contract of character offsets, including astral characters.
  const chars = Array.from(text);
  if (offset > chars.length) return null;
  const end = offset + dashboardPageChars;
  return {...target.entry, sha256: sha256(text), text: chars.slice(offset, end).join(''),
    next_offset: end < chars.length ? end : null,
    deployment: receipt.source_kind === 'reviewed_local_yaml' ? 'reviewed_local_yaml_projection_only' : 'reviewed_git_projection_only',
    provenance: {revision: receipt.source_revision, sources: receipt.sources,
      ...(receipt.base_revision && {base_revision: receipt.base_revision, source_kind: receipt.source_kind}),
      projection_receipt_sha256: dashboardReceiptSha},
    home_assistant_loaded: {state: 'unknown', sha256: null, observed_at: null,
      reason: 'active_configuration_not_observed_by_projection'},
    coverage: ['card_fields_and_display_windows_only', 'no_live_states_history_or_action_controls']};
}

function success(id, data) {
  return {jsonrpc: '2.0', id, result: {content: [{type: 'text', text: JSON.stringify(data)}],
    structuredContent: data}};
}

// A static reason code (snake_case) is safe to pass on even when it is not classified above; free text
// (an exception message, a path, a value) is never echoed and stays observation_unconfirmed.
const REASON_CODE = /^(?=.{3,64}$)[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

function diagnostic(name, reason) {
  const known = states.get(reason);
  const state = known ?? 'unknown';
  const code = typeof reason === 'string' && REASON_CODE.test(reason);
  const safeReason = known ? reason : code ? reason : 'observation_unconfirmed';
  return {state, reason: safeReason, collection_error: safeReason,
    reason_class: known ? 'classified' : code ? 'unclassified_code' : 'withheld_free_text',
    source: `mcp.${name}`, automatic_retry: false};
}

function validRequest(request) {
  const params = request.params;
  return plainObject(params) && request.jsonrpc === '2.0'
    && (Number.isSafeInteger(request.id) ||
        (typeof request.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(request.id)))
    && Object.keys(request).every(key => ['jsonrpc', 'id', 'method', 'params'].includes(key))
    && Object.keys(params).every(key => ['name', 'arguments', '_meta'].includes(key))
    && (!Object.hasOwn(params, '_meta') || plainObject(params._meta))
    && plainObject(params.arguments);
}

export function makeObservationRoute(prior, invoke, audit = () => {},
    {incidentLookup = true, readReceipt = readDashboardReceipt} = {}) {
  return async request => {
    const name = request?.params?.name;
    if (request?.method === 'tools/call' && validRequest(request)) {
      const args = request.params.arguments;
      const firstPage = name === 'project_files' && args.host === 'raspberry' &&
        args.category === 'homeassistant' && args.offset === 0 && Object.keys(args).length === 3;
      const target = dashboardEntries.get(args.file_id);
      const reading = name === 'project_read' && target !== undefined;
      const editing = name === 'project_prepare_edit' && target !== undefined;
      if (reading && (args.host !== 'raspberry' || !Number.isSafeInteger(args.offset) ||
          args.offset < 0 || args.offset > maxDashboardReceiptBytes || Object.keys(args).length !== 3)) {
        return success(request.id, diagnostic(name, 'invalid_parameters'));
      }
      const receipt = firstPage || reading || editing ? verifiedDashboard(readReceipt) : null;
      if (receipt && editing) {
        return {jsonrpc: '2.0', id: request.id, result: {isError: true,
          content: [{type: 'text', text: 'read_only_catalog_target'}]}};
      }
      if (receipt) {
        // Match the existing catalogue envelope, including the active backend
        // gate, before serving the virtual public data under this tool.
        const catalogue = firstPage ? request : {...request, params: {...request.params,
          name: 'project_files', arguments: {host: 'raspberry', category: 'homeassistant', offset: 0}}};
        const response = await prior(catalogue);
        const data = response?.result?.structuredContent;
        if (response?.result?.isError === true || !Array.isArray(data?.files) || data.collection_error != null) {
          return firstPage ? response : success(request.id, diagnostic(name, 'dashboard_projection_catalogue_unconfirmed'));
        }
        // Roll forward cleanly if the native catalogue already owns the IDs.
        if (data.files.some(row => dashboardEntries.has(row.file_id))) {
          return firstPage ? response : prior(request);
        }
        if (firstPage) {
          return success(request.id, {...data,
            files: [...data.files, ...Array.from(dashboardEntries.values(), ({entry}) => entry)],
            system_dashboard_projection: {state: 'available', virtual_count: dashboardEntries.size,
              pagination: 'virtual_entries_only_on_first_page;offset_and_total_count_static_catalog'}});
        }
        const result = dashboardResponse(receipt, target, args.offset);
        if (result === null) return success(request.id, diagnostic(name, 'invalid_parameters'));
        const observation_id = randomUUID();
        audit({tool: name, id: observation_id, success: true});
        return success(request.id, {...result, observation_id});
      }
    }
    if (request?.method === 'tools/call' && name === toolName && incidentLookup && validRequest(request)) {
      const args = request.params.arguments;
      if (Object.keys(args).length !== 3 || args.host !== 'raspberry' ||
          ![args.object_id, args.revision].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) {
        return success(request.id, diagnostic(name, 'invalid_incident_identifier'));
      }
      try {
        audit({tool: name, outcome: 'started'});
        const value = await invoke({name, arguments: args});
        audit({tool: name, outcome: 'ok'});
        return success(request.id, value);
      } catch (error) {
        audit({tool: name, outcome: 'rejected'});
        return success(request.id, diagnostic(name, error?.message));
      }
    }
    const response = await prior(request);
    if (request?.method === 'tools/list' && incidentLookup && Array.isArray(response?.result?.tools)) {
      response.result.tools.push(structuredClone(descriptor));
    }
    if (request?.method !== 'tools/call' || !observationTools.has(name) || !validRequest(request)) return response;
    const result = response?.result;
    const entry = result?.content?.[0];
    if (result?.isError === true && result.content?.length === 1 && entry?.type === 'text') {
      return success(response.id, diagnostic(name, entry.text));
    }
    // Some connectors treat the explicit isError field as a failed tool reply.
    // Use the same success envelope as a registered task receipt.
    if (name === 'codex_task_status' && result?.isError === false &&
        result.structuredContent?.state === 'absent') {
      return success(response.id, result.structuredContent);
    }
    return response;
  };
}
