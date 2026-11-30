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
