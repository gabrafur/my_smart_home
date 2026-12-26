import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {makeTaskAbsenceRoute} from './task-absence/task-absence-route.mjs';

const id = 'a'.repeat(32);
const call = (kind, name = 'codex_task_status') => ({jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name, arguments: {host: 'raspberry', kind, operation_id: id}}});
const error = text => ({jsonrpc: '2.0', id: 7, result: {isError: true, content: [{type: 'text', text}]}});
const via = (response, request) => makeTaskAbsenceRoute(async () => response)(request);
const create = {jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: 'codex_task_create',
  arguments: {host: 'raspberry', operation_id: id, task_key: 'Bad_Key', objective: 'o', acceptance: 'a'}}};

// A refusal raised before any intent is readable instead of a bare INVALID_ARGUMENT.
{
  const note = {codex_account: {state: 'observed', reason: 'codex_usage_available'}, likely_reason: null};
  const refused = {jsonrpc: '2.0', id: 7, result: {isError: true, content: [{type: 'text', text: 'invalid_task_key'}, {type: 'text', text: JSON.stringify(note)}]}};
  const r = await via(refused, create);
  assert.equal(r.result.isError, false);
  const v = r.result.structuredContent;
  assert.deepEqual(JSON.parse(r.result.content[0].text), v);
  assert.equal(v.state, 'refused'); assert.equal(v.reason, 'invalid_task_key'); assert.equal(v.tool, 'codex_task_create');
  assert.match(v.meaning, /a-z0-9-/);
  assert.equal(v.task_created, false); assert.equal(v.instruction_sent, false); assert.equal(v.automatic_retry, false);
  assert.equal(v.operation_id, id);
  assert.deepEqual(v.codex_account, note.codex_account);
  const send = {...create, params: {name: 'codex_task_send', arguments: {host: 'raspberry', operation_id: id, task_id: id, text: 't'}}};
  const s2 = await via({jsonrpc: '2.0', id: 7, result: {isError: true, content: [{type: 'text', text: 'task_send_spacing'}]}}, send);
  assert.equal(s2.result.structuredContent.reason, 'task_send_spacing');
  assert.equal(s2.result.structuredContent.codex_account, undefined);
}

for (const [reason, kind] of [['task_not_found', 'creation'], ['send_not_found', 'turn']]) {
  const r = await via(error(reason), call(kind));
  assert.equal(r.result.isError, false);
  const v = r.result.structuredContent;
  assert.deepEqual(JSON.parse(r.result.content[0].text), v);
  assert.equal(v.state, 'absent'); assert.equal(v.reason, reason); assert.equal(v.operation_id, id);
  // Absence never authorizes an effect or a retry.
  assert.equal(v.new_task_authorized, false); assert.equal(v.automatic_retry, false);
}
// Refusals, uncertainty, mismatched kinds, other tools and successes pass through untouched.
for (const [response, request] of [
  [error('invalid_task_identifier'), call('creation')], [error('operation_unavailable'), call('creation')],
  [error('task_not_found'), call('turn')], [error('send_not_found'), call('creation')],
  [error('task_not_found'), call('creation', 'codex_task_send')],
  [error('operation_id_conflict'), create], [error('creation_unconfirmed'), create],
  [error('invalid_task_key'), call('creation', 'codex_task_reconcile')],
  [{jsonrpc: '2.0', id: 7, result: {isError: true, content: [{type: 'text', text: 'x'}, {type: 'text', text: '{}'}, {type: 'text', text: '{}'}]}}, create],
  [{jsonrpc: '2.0', id: 7, result: {structuredContent: {state: 'created'}}}, call('creation')],
  [{jsonrpc: '2.0', id: 7, error: {code: -32602, message: 'x'}}, call('creation')],
]) assert.equal(await via(response, request), response);
const listed = {jsonrpc: '2.0', id: 1, result: {tools: []}};
assert.equal(await via(listed, {jsonrpc: '2.0', id: 1, method: 'tools/list'}), listed);

// The task service's own refusals are readable too.
for (const reason of ['rate_limited', 'access_closed', 'resources_busy', 'prior_send_requires_reconciliation']) {
  const v = (await via(error(reason), create)).result.structuredContent;
  assert.deepEqual([v.state, v.reason, v.task_created, v.instruction_sent], ['refused', reason, false, false]);
}
// The capability list says what the task service would refuse now; silence is unknown, not open.
{
  const capabilities = {jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: 'maintenance_capabilities', arguments: {host: 'raspberry'}}};
  const listing = () => ({jsonrpc: '2.0', id: 7, result: {structuredContent: {evidence: {data: {tool_names: ['x']}}}, content: [{type: 'text', text: '{}'}]}});
  const read = async ask => {
    const r = (await makeTaskAbsenceRoute(async () => listing(), ask)(capabilities)).result;
    assert.deepEqual(JSON.parse(r.content[0].text), r.structuredContent);
    assert.deepEqual(r.structuredContent.evidence.data.tool_names, ['x']);
    return r.structuredContent.evidence.data.eva_task_admission;
  };
  const seen = {state: 'observed', create: {open: false, blocked_by: ['created_task_reserved']}};
  assert.deepEqual(await read(async () => seen), seen);
  for (const ask of [async () => { throw Error('scope_refused'); }, async () => null, undefined]) {
    const v = await read(ask);
    assert.deepEqual([v.state, v.collection_error, v.grants_permission], ['unknown', 'eva_task_admission_unavailable', false]);
  }
  const failed = {jsonrpc: '2.0', id: 7, result: {isError: true, content: []}};
  assert.equal(await makeTaskAbsenceRoute(async () => failed, async () => seen)(capabilities), failed);
}

// The operator pins exactly the reviewed sources of this repository.
const here = fileURLToPath(new URL('.', import.meta.url));
const check = spawnSync('python3', ['-B', here + 'task-absence/install.py', 'selftest'], {encoding: 'utf8'});
assert.equal(check.status, 0, check.stderr);
assert.equal(JSON.parse(check.stdout).state, 'sources_match');
const upgrade = spawnSync('python3', ['-B', here + 'task-absence/refusal-upgrade.py', 'selftest'], {encoding: 'utf8'});
assert.equal(upgrade.status, 0, upgrade.stderr);
assert.equal(JSON.parse(upgrade.stdout).state, 'source_matches');
console.log('task absence route: typed absence, readable pre-intent refusals, untouched uncertainty and pinned sources passed');
