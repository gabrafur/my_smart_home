import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { collect, createBudgetedDockerRunner, DOCKER_TOTAL_BUDGET_MS } from './collect.mjs';
import { diagnosticLine, publishOnce, serializeSnapshot } from './publish.mjs';
import { project, MAX_BYTES } from './core.mjs';
import { dispatch } from './server.mjs';
import { makeStorageRoute } from './runtime-source/storage-maintenance/route.mjs';
import { temporaryReviewEvidence } from './runtime-source/storage-maintenance/storage-temporary-review.mjs';

const collectorPath = fileURLToPath(new URL('./collect.mjs', import.meta.url));
const publisherPath = fileURLToPath(new URL('./publish.mjs', import.meta.url));
const fakeSnapshot = () => ({
  observed_at: '2026-11-12T00:00:00.000Z',
  services: [], logs: [], backups: {},
});
const inspect = service => ['inspect', '--format', '{{json .State.Status}}|{{if .State.Health}}{{json .State.Health.Status}}{{else}}"not_configured"{{end}}|{{json .Config.Image}}|{{json (index .Config.Labels "io.hass.version")}}|{{json (index .Config.Labels "org.opencontainers.image.version")}}|{{json (index .Config.Labels "org.label-schema.version")}}', service];
const logs = service => ['logs', '--since', '15m', '--tail', '100', service];

test('one monotonic eight-second budget bounds every fixed Docker call', () => {
  let now = 0;
  const calls = [];
  const metrics = {docker_calls: 0, docker_timeouts: 0, docker_failures: 0,
    docker_elapsed_ms: 0, docker_budget_exhausted: false, last_docker_failure: null};
  const run = createBudgetedDockerRunner((args, timeout) => {
    calls.push({args, timeout});
    now += timeout;
    return 'ok';
  }, () => now, metrics);

  for (const service of ['homeassistant', 'nodered', 'mosquitto']) {
    assert.equal(run(inspect(service)), 'ok');
    assert.equal(run(logs(service)), 'ok');
  }
  assert.equal(calls.length, 6);
  assert.deepEqual(calls.map(call => call.timeout), [1500, 1500, 1500, 1500, 1500, 500]);
  assert.equal(now, DOCKER_TOTAL_BUDGET_MS);
  assert.throws(() => run(inspect('homeassistant')), /docker_total_budget_exhausted/);
  assert.equal(calls.length, 6, 'exhausted budget must skip invocation');
  assert.equal(metrics.docker_budget_exhausted, true);
  assert.equal(metrics.docker_elapsed_ms, DOCKER_TOTAL_BUDGET_MS);
  assert.throws(() => run(['inspect', '--format', 'private', 'homeassistant']), /fixed_docker_request_refused/);
});

test('successful and failed Docker calls both contribute bounded elapsed time', () => {
  let now = 0;
  const metrics = {docker_calls: 0, docker_timeouts: 0, docker_failures: 0,
    docker_elapsed_ms: 0, docker_budget_exhausted: false, last_docker_failure: null};
  let call = 0;
  const run = createBudgetedDockerRunner((_args, timeout) => {
    now += call++ === 0 ? 300 : timeout;
    if (call === 2) { const error = Error('private sentinel'); error.code = 'ETIMEDOUT'; throw error; }
    return 'ok';
  }, () => now, metrics);
  assert.equal(run(inspect('homeassistant')), 'ok');
  assert.throws(() => run(logs('homeassistant')), /docker_unavailable/);
  assert.equal(metrics.docker_elapsed_ms, 1800);
  assert.equal(metrics.docker_failures, 1);
  assert.equal(metrics.docker_timeouts, 1);
  assert.equal(metrics.last_docker_failure, 'command_timeout');
});

test('publisher imports in-process collector and keeps a direct CLI import guard', () => {
  const publisher = fs.readFileSync(publisherPath, 'utf8');
  const collector = fs.readFileSync(collectorPath, 'utf8');
  assert.match(publisher, /from ['"]\.\/collect\.mjs['"]/);
  assert.doesNotMatch(publisher, /execFileSync|spawnSync|\/usr\/bin\/node/);
  assert.match(collector, /import\.meta\.url === pathToFileURL\(process\.argv\[1\]\)\.href/);
  assert.match(publisher, /import\.meta\.url === pathToFileURL\(process\.argv\[1\]\)\.href/);
  assert.equal(project(fakeSnapshot()).host, 'raspberry');
});

test('diagnostics have a fixed allowlist and never include exception text', () => {
  const line = diagnosticLine({phase: 'private phase', failure_class: 'private cause',
    elapsed_ms: 500, docker_calls: 99, docker_elapsed_ms: 9000});
  assert.ok(Buffer.byteLength(line) <= 768);
  const row = JSON.parse(line);
  assert.equal(row.phase, 'collect');
  assert.equal(row.failure_class, 'collector_failure');
  assert.equal(row.docker_calls, 6);
  assert.equal(row.docker_elapsed_ms, 8000);
  assert.doesNotMatch(line, /private/);

  let stderr = '';
  const code = publishOnce({collect: () => { throw Error('do-not-leak-this-secret'); },
    writeFile: () => assert.fail('collection failure must not write'),
    rename: () => assert.fail('collection failure must not rename'),
    unlink: () => {}, writeError: value => { stderr += value; }, pid: 987654});
  assert.equal(code, 1);
  assert.match(stderr, /^collector_failed\n/);
  assert.doesNotMatch(stderr, /do-not-leak-this-secret/);
});

test('serialized snapshot stays within the protocol cap before any write', () => {
  const output = serializeSnapshot(fakeSnapshot());
  assert.ok(Buffer.byteLength(output) <= MAX_BYTES);
  assert.equal(JSON.parse(output).host, 'raspberry');
  assert.throws(() => serializeSnapshot(fakeSnapshot(), 1), /snapshot_bound/);
});

const reviewAt = '2000-01-01T12:00:00+00:00';
const reviewNow = Date.parse(reviewAt);
const reviewFixture = {
  status: 'review_suggested', reason: 'persistent_candidates', observed_at: reviewAt,
  allocated_bytes: 4096, persistent_allocated_bytes: 4096, candidate_count: 1,
  coverage: ['var_tmp', 'user_publish_cache'],
};
const diskRequest = {name: 'disk_space', arguments: {host: 'raspberry'}};
const reviewSnapshot = review => ({...fakeSnapshot(), disk: {total_bytes: 100, available_bytes: 50,
  external_temporary_review: review}});

test('fixed Storage Health observation reaches only disk_space with sanitization and its own clock', async () => {
  const observationTime = Date.now() - 1000;
  const expected = {...reviewFixture, observed_at: new Date(observationTime).toISOString()};
  const review = {...expected, history: {fingerprint: 'private-sentinel'}, path: '/private-sentinel', cleanup_authorized: true};
  const source = collect(() => { throw Error('synthetic Docker unavailable'); }, () => '', () => reviewSnapshot(review).disk);
  const snapshot = JSON.parse(serializeSnapshot(source));
  assert.deepEqual(snapshot.disk.external_temporary_review, expected);

  const request = {jsonrpc: '2.0', id: 1, method: 'tools/call', params: diskRequest};
  const route = makeStorageRoute(
    input => dispatch(input, () => snapshot, () => {}),
    async () => ({}), null, () => {}, () => snapshot.disk.external_temporary_review,
  );
  const {result} = await route(request);
  assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text));
  assert.equal(result.structuredContent.data.total_bytes, 100);
  assert.equal(result.structuredContent.data.available_bytes, 50);
  assert.equal(result.structuredContent.data.external_temporary_review.observed_at, expected.observed_at);
  assert.equal(result.structuredContent.data.external_temporary_review.cleanup_authorized, false);
  assert.doesNotMatch(JSON.stringify(result), /private-sentinel/);
  assert.equal(result.structuredContent.data.external_temporary_review.suggested_next_step, 'request_targeted_read');
  assert.doesNotMatch(
    JSON.stringify(await route({...request, params: {...diskRequest, name: 'service_health'}})),
    /external_temporary_review/,
  );
});

test('temporary review distinguishes stale, partial and invalid source evidence', () => {
  const projectReview = (value, now = reviewNow) => temporaryReviewEvidence(value, now);
  const stale = projectReview(reviewFixture, reviewNow + 7 * 3600 * 1000 + 1);
  assert.equal(stale.state, 'stale');
  assert.equal(stale.observed_at, reviewAt);
  assert.equal(stale.suggested_next_step, null);
  assert.equal(projectReview(reviewFixture, reviewNow + 7 * 3600 * 1000).state, 'observed');
  assert.equal(projectReview(reviewFixture, reviewNow - 1).collection_error, 'source_clock_ahead');

  const partial = projectReview({...reviewFixture, status: 'partial', reason: 'incomplete_scan', coverage: []});
  assert.equal(partial.state, 'partial');
  assert.equal(partial.counts_are_lower_bounds, true);
  assert.equal(partial.suggested_next_step, 'request_targeted_read');
  const clear = projectReview({...reviewFixture, status: 'clear', reason: 'insufficient_history', persistent_allocated_bytes: 0});
  assert.equal(clear.state, 'observed');
  assert.equal(clear.suggested_next_step, null);

  for (const malformed of [null, {...reviewFixture, reason: '/private'}, {...reviewFixture, coverage: ['/private']},
    {...reviewFixture, candidate_count: 49}, {...reviewFixture, allocated_bytes: true},
    {...reviewFixture, observed_at: '2026-02-30T18:56:52+00:00'}]) {
    const result = projectReview(malformed);
    assert.equal(result.state, 'unknown');
    assert.equal(result.collection_error, 'temporary_review_missing_or_invalid');
    assert.equal(result.allocated_bytes, undefined);
    assert.equal(result.cleanup_authorized, false);
  }
});

test('atomic publication failure removes only its fixed temporary file', () => {
  const calls = [];
  let stderr = '';
  const code = publishOnce({collect: () => ({snapshot: fakeSnapshot()}), pid: 987655,
    writeFile: (path, bytes, options) => calls.push(['write', path, bytes, options]),
    rename: (from, to) => { calls.push(['rename', from, to]); throw Error('secret rename detail'); },
    unlink: path => calls.push(['unlink', path]), writeError: value => { stderr += value; }});
  assert.equal(code, 1);
  assert.deepEqual(calls.map(row => row[0]), ['write', 'rename', 'unlink']);
  assert.equal(calls[0][1], '/run/raspberry-mcp/snapshot.987655.tmp');
  assert.equal(calls[0][3].flag, 'wx');
  assert.equal(calls[0][3].mode, 0o640);
  assert.equal(calls[1][2], '/run/raspberry-mcp/snapshot.json');
  assert.equal(calls[2][1], '/run/raspberry-mcp/snapshot.987655.tmp');
  assert.match(stderr, /^collector_failed\n/);
  assert.doesNotMatch(stderr, /secret rename detail/);
});

test('diagnostic output failure cannot undo a snapshot after atomic rename', () => {
  const calls = [];
  const code = publishOnce({collect: () => ({snapshot: fakeSnapshot(), diagnostics: {
      docker_failures: 1, docker_timeouts: 0, docker_budget_exhausted: false,
      elapsed_ms: 3, docker_calls: 1, docker_elapsed_ms: 2}}), pid: 987656,
    writeFile: path => calls.push(['write', path]), rename: (from, to) => calls.push(['rename', from, to]),
    unlink: path => calls.push(['unlink', path]), writeError: () => { throw Error('stderr unavailable'); }});
  assert.equal(code, 0);
  assert.deepEqual(calls.map(row => row[0]), ['write', 'rename']);
});
