import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {makeObservationRoute} from './observation-route.mjs';
import {makeTaskAbsenceRoute} from './task-absence/task-absence-route.mjs';

const request = (name, args = {}) => ({
  jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name, arguments: {host: 'raspberry', ...args}},
});
const refusal = text => ({jsonrpc: '2.0', id: 7, result: {isError: true, content: [{type: 'text', text}]}});
const systemProjection = readFileSync(new URL(
  './runtime-source/nodered-reader-binding/system-dashboard-projection.json', import.meta.url));
const rawDashboard = {file_id: '7bf6c65a3e63f78cf87f5fdc552041c4', path: 'homeassistant/dashboards/sistema.yaml'};
const dashboardCatalogue = {files: [rawDashboard], total: 1, next_offset: null};
const homeassistantPage = request('project_files', {category: 'homeassistant', offset: 0});

test('preserves true absence in the same envelope as a known task receipt', async () => {
  const route = makeObservationRoute(makeTaskAbsenceRoute(async () => refusal('task_not_found')));
  const result = (await route(request('codex_task_status', {kind: 'creation', operation_id: 'a'.repeat(32)}))).result;
  assert.equal(result.structuredContent.state, 'absent');
  assert.equal(result.structuredContent.reason, 'task_not_found');
  assert.equal(result.structuredContent.new_task_authorized, false);
  assert.equal(Object.hasOwn(result, 'isError'), false);
});

test('returns separate sanitized refusals for reads and preserves write errors', async () => {
  for (const [name, reason, state] of [
    ['codex_task_status', 'task_v2_source_changed', 'unknown'],
    ['codex_thread_read', 'control_lease_expired', 'access_denied'],
    ['nodered_admin_read', 'metadata_closed_response_required', 'unavailable'],
    ['nodered_admin_read', 'nodered_admin_parameters_refused', 'invalid_request'],
    ['project_read', 'local_changes_detected', 'unavailable'],
  ]) {
    const route = makeObservationRoute(async () => refusal(reason));
    const data = (await route(request(name))).result.structuredContent;
    assert.equal(data.state, state);
    assert.equal(data.reason, reason);  // an unclassified static code is passed on, marked as such
    assert.equal(data.reason_class, state === 'unknown' ? 'unclassified_code' : 'classified');
  }
  for (const text of ['Error: ENOENT /mnt/data/docker/x', 'boom', 'Read failed at offset 24000 of secret.yaml']) {
    const data = (await makeObservationRoute(async () => refusal(text))(request('project_read'))).result.structuredContent;
    assert.equal(data.reason, 'observation_unconfirmed');
    assert.equal(data.reason_class, 'withheld_free_text');
  }
  const writeError = refusal('metadata_closed_response_required');
  const route = makeObservationRoute(async () => writeError);
  assert.equal(await route(request('nodered_admin_apply')), writeError);
});

test('incident lookup rejects extra fields and forwards only the exact read request', async () => {
  const calls = [];
  const route = makeObservationRoute(async () => ({result: {tools: []}}), async call => {
    calls.push(call);
    return {state: 'found'};
  });
  const catalogue = await route({method: 'tools/list'});
  assert.equal(catalogue.result.tools[0].annotations.readOnlyHint, true);
  const args = {object_id: 'a'.repeat(64), revision: 'b'.repeat(64)};
  for (const bad of [{...args, path: '/elsewhere'}, {...args, revision: 'b'.repeat(32)}]) {
    const result = await route(request('codex_task_find_incident', bad));
    assert.equal(result.result.structuredContent.state, 'invalid_request');
  }
  const result = await route(request('codex_task_find_incident', args));
  assert.equal(result.result.structuredContent.state, 'found');
  assert.deepEqual(calls, [{name: 'codex_task_find_incident', arguments: {host: 'raspberry', ...args}}]);
});

test('official frontend reads both pinned projections using existing catalogue admission', async t => {
  const calls = [];
  const prior = async query => {
    calls.push(query);
    return query.params.name === 'project_files'
      ? {id: query.id, result: {structuredContent: dashboardCatalogue}}
      : refusal('local_changes_detected');
  };
  const audited = [];
  const route = makeObservationRoute(prior, undefined, row => audited.push(row),
    {readReceipt: () => systemProjection});
  const first = (await route(homeassistantPage)).result.structuredContent;
  assert.deepEqual(first.files[0], rawDashboard);
  assert.equal(first.total, dashboardCatalogue.total);
  assert.equal(first.files.length, 3);
  assert.equal((await route(request('project_files', {category: 'homeassistant', offset: 30})))
    .result.structuredContent.files.length, 1);
  const raw = await route(request('project_read', {file_id: rawDashboard.file_id, offset: 0}));
  assert.equal(raw.result.structuredContent.reason, 'local_changes_detected');
  assert.equal(calls[2].params.name, 'project_read');
  const examples = [];
  for (const row of first.files.slice(1)) {
    assert.equal(row.read_only, true);
    assert.equal(row.virtual, true);
    let offset = 0, text = '', digest;
    for (; offset !== null;) {
      const out = (await route(request('project_read', {file_id: row.file_id, offset}))).result.structuredContent;
      assert.deepEqual(calls.at(-1), homeassistantPage);
      assert.equal(out.home_assistant_loaded.state, 'unknown');
      assert.equal(out.provenance.sources.length, 2);
      assert.equal(out.provenance.revision, null);
      assert.match(out.provenance.base_revision, /^[a-f0-9]{40}$/);
      assert.equal(out.provenance.source_kind, 'reviewed_local_yaml');
      assert.match(out.observation_id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
      assert.equal(audited.at(-1).id, out.observation_id);
      digest ??= out.sha256;
      assert.equal(out.sha256, digest);
      text += out.text;
      offset = out.next_offset;
    }
    assert.equal(createHash('sha256').update(text).digest('hex'), digest);
    const data = JSON.parse(text);
    assert.equal(data.label, row.label);
    if (data.view === 'saude') {
      assert.doesNotMatch(text, /raspberry_pi_(?:swap|memory_pressure|board_fan)|zigbee_firmware_update/);
      assert.match(text, /sensor\.raspberry_projects_mcp_state/);
      assert.match(text, /sensor\.raspberry_vault_state/);
      const cards = data.sections.flatMap(section => section.cards);
      for (const name of ['git', 'offsite', 'restore']) {
        const entity = `sensor.backup_result_${name}`;
        assert.ok(cards.some(card => card.fields?.some(field => field.entity === entity && field.attribute === 'freshness')));
      }
      const services = data.sections.find(section => section.label === 'Serviços');
      const tuya = services.cards.find(card => card.kind === 'summary' && card.label === 'Tuya');
      assert.deepEqual(tuya?.fields, [
        {entity: 'sensor.tuya_devices_state'},
        ...['monitored_device_count', 'confirmed_offline_device_count']
          .map(attribute => ({entity: 'sensor.tuya_devices_state', attribute})),
      ]);
      assert.match(text, /"status_ref":"nodered_incident","read_entity":"binary_sensor\.nodered_runtime_incident"/);
      assert.doesNotMatch(text, /input_boolean\.nodered_runtime_incident|"attribute":"offline_devices"/);
    } else {
      assert.match(text, /sensor\.raspberry_pi_board_fan_status/);
      assert.match(text, /sensor\.raspberry_pi_memory_pressure/);
      assert.match(text, /sensor\.raspberry_pi_psi_some/);
    }
    assert.doesNotMatch(text, /tap_action|secrets.yaml|RTX 4070|script\.raspberry/);
    const edit = await route(request('project_prepare_edit', {file_id: row.file_id}));
    assert.equal(edit.result.content[0].text, 'read_only_catalog_target');
    examples.push({file_id: row.file_id, label: row.label, sha256: digest, loaded: 'unknown'});
  }
  assert.ok(audited.every(row => row.tool === 'project_read' && row.success === true));
  assert.equal(new Set(audited.map(row => row.id)).size, audited.length);
  t.diagnostic(JSON.stringify({environment: 'frontend_fixture', legacy_raw: raw.result.structuredContent.reason,
    projections: examples}));
});

test('frontend projection rejects malformed inputs and respects catalogue refusal or unverified receipt', async () => {
  let refuses = false;
  let receipt = systemProjection;
  let last;
  const prior = async query => {
    last = query;
    return !refuses && query.params.name === 'project_files'
      ? {id: query.id, result: {structuredContent: dashboardCatalogue}}
      : refusal(refuses ? 'operation_unavailable' : 'target_not_allowed');
  };
  const route = makeObservationRoute(prior, undefined, undefined, {readReceipt: () => receipt});
  const first = await route(homeassistantPage);
  const {file_id} = first.result.structuredContent.files[1];
  for (const extra of [{path: '/other'}, {host: 'other'}, {offset: false}]) {
    const value = (await route(request('project_read', {file_id, offset: 0, ...extra}))).result.structuredContent;
    assert.equal(value.reason, 'invalid_parameters');
    assert.deepEqual(last, homeassistantPage);
  }
  const outside = request('project_read', {file_id: 'f'.repeat(32), offset: 0});
  assert.equal((await route(outside)).result.structuredContent.reason, 'target_not_allowed');
  assert.equal(last, outside);
  refuses = true;
  const projected = request('project_read', {file_id, offset: 0});
  assert.equal((await route(projected)).result.structuredContent.reason, 'dashboard_projection_catalogue_unconfirmed');
  refuses = false;
  receipt = Buffer.concat([systemProjection, Buffer.from(' ')]);
  assert.equal((await route(homeassistantPage)).result.structuredContent.files.length, 1);
  assert.equal((await route(projected)).result.structuredContent.reason, 'target_not_allowed');
});
