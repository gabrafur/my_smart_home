// A missing receipt is an answer, not a malformed request. Without this overlay the
// isError reply of codex_task_status reaches some clients as INVALID_ARGUMENT, and the
// assistant cannot tell a proven absence from a refusal. Everything else is unchanged.
const ABSENT = new Map([['task_not_found', 'creation'], ['send_not_found', 'turn']]);
const plain = x => x !== null && typeof x === 'object' && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
export function absence(request, response) {
  const args = request?.params?.arguments;
  if (request?.method !== 'tools/call' || request.params?.name !== 'codex_task_status' || !plain(args)) return null;
  const content = response?.result?.content;
  if (response?.result?.isError !== true || !Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text') return null;
  // The reason must match the requested kind; anything else stays an error.
  if (ABSENT.get(content[0].text) !== args.kind) return null;
  return {state: 'absent', kind: args.kind, operation_id: args.operation_id, reason: content[0].text,
    source: 'task_control_retained_receipts', record_found: false, dispatch_proven: false,
    coverage: ['retained_adapter_receipts_only', 'not_proof_that_no_other_channel_acted'],
    new_task_authorized: false, automatic_retry: false,
    next_step: 'use_codex_task_list_to_find_registered_tasks_before_proposing_a_new_one', collection_error: null};
}

// The same client also hides the reason of a refused codex_task_create/send behind
// INVALID_ARGUMENT, so a typo, a busy adapter and an exhausted account look alike. These
// codes are raised before the adapter persists any create/send intent (task_control.py
// validate/admission, task_store.py task_spec/idle); nothing was created or sent.
const BEFORE_INTENT = {
  task_scope_refused: 'arguments must be exactly host plus the documented fields',
  task_request_byte_limit: 'request larger than 12000 bytes',
  invalid_task_identifier: 'operation_id/task_id must be 32 lowercase hex characters',
  invalid_operation_id: 'operation_id must be 32 lowercase hex characters',
  invalid_task_key: 'task_key must match ^[a-z][a-z0-9-]{2,63}$ (lowercase, digits, hyphens)',
  invalid_task_text: 'objective 1-4000 / acceptance 1-1500 / text 1-6000 characters, no NUL',
  duplicate_task_key: 'task_key already used; choose a new one',
  root_task_admission_disabled: 'task admission disabled by the owner policy',
  task_admission_revoked: 'task admission revoked; only the owner can reopen it',
  task_send_budget_exhausted: 'daily task budget used; wait for the 24 h window',
  task_send_spacing: 'less than the minimum spacing since the last task; wait and try once',
  task_memory_pressure: 'host has under 2 GiB available memory; try later',
  task_disk_pressure: 'host disk has under 15% free; try later',
  task_cpu_pressure: 'host load above CPU count; try later',
  prior_task_requires_reconciliation: 'an earlier task is still running or uncertain; observe it first',
  created_task_reserved: 'a created task has not received its instruction; send to it or reconcile it',
  result_requires_central_reconciliation: 'a finished result awaits codex_task_reconcile',
  send_scope_refused: 'arguments must be exactly host, operation_id, task_id and text',
  task_not_admitted: 'task_id is not a created task that accepts instructions',
  prior_send_requires_reconciliation: 'an earlier instruction is still running, uncertain or not acknowledged; observe and reconcile it first',
  access_closed: 'task access is closed or revoked by the owner',
  rate_limited: 'under 60 s since the last instruction, or 48 instructions in 24 h; see eva_task_admission.next_send_at in maintenance_capabilities',
  resources_busy: 'the host is short of memory, disk or CPU; try later',
  other_task_reserved: 'another created task is still reserved; reconcile it first',
};
const REFUSABLE = new Set(['codex_task_create', 'codex_task_send']);
export function refusal(request, response) {
  const args = request?.params?.arguments;
  if (request?.method !== 'tools/call' || !REFUSABLE.has(request.params?.name) || !plain(args)) return null;
  const result = response?.result, content = result?.content;
  if (result?.isError !== true || !Array.isArray(content) || content.length < 1 || content.length > 2 || content[0]?.type !== 'text') return null;
  const reason = content[0].text;
  if (!Object.hasOwn(BEFORE_INTENT, reason)) return null;
  const value = {state: 'refused', tool: request.params.name, reason, meaning: BEFORE_INTENT[reason],
    operation_id: typeof args.operation_id === 'string' && /^[a-f0-9]{32}$/.test(args.operation_id) ? args.operation_id : null,
    refused_before_intent: true, task_created: false, instruction_sent: false, automatic_retry: false,
    next_step: 'fix_the_reason_then_retry_once_with_a_new_operation_id', collection_error: null};
  // Keep the account note the account route appended, when present.
  for (const key of ['codex_account', 'likely_reason']) if (plain(result.structuredContent) && key in result.structuredContent) value[key] = result.structuredContent[key];
  if (!('codex_account' in value) && content[1]?.type === 'text') {
    try { const note = JSON.parse(content[1].text); if (plain(note) && plain(note.codex_account)) { value.codex_account = note.codex_account; value.likely_reason = note.likely_reason ?? null; } } catch {}
  }
  return value;
}

// maintenance_capabilities lists the task tools but not what the task service would refuse now. The
// service answers from its registry alone; a missing answer is unknown, never open.
const askAdmission = async () => {
  const {evaCall} = await import('./eva-task-client.mjs');
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('late')), 5000); });
  try { return await Promise.race([evaCall({name: 'codex_task_admission', arguments: {host: 'raspberry'}}), late]); }
  finally { clearTimeout(timer); }
};
async function withAdmission(response, ask) {
  const result = response?.result, data = result?.structuredContent?.evidence?.data;
  if (result?.isError === true || !plain(data)) return response;
  let value;
  try { value = await ask(); if (!plain(value) || value.state !== 'observed') throw Error(); }
  catch { value = {state: 'unknown', collection_error: 'eva_task_admission_unavailable', grants_permission: false, automatic_retry: false}; }
  data.eva_task_admission = value;
  result.content = [{type: 'text', text: JSON.stringify(result.structuredContent)}];
  return response;
}
export function makeTaskAbsenceRoute(prior, ask = askAdmission) {
  return async (request, ...rest) => {
    const response = await prior(request, ...rest);
    if (request?.method === 'tools/call' && request.params?.name === 'maintenance_capabilities') return withAdmission(response, ask);
    const value = absence(request, response) ?? refusal(request, response);
    if (!value) return response;
    return {jsonrpc: '2.0', id: response.id, result: {content: [{type: 'text', text: JSON.stringify(value)}], structuredContent: value, isError: false}};
  };
}
