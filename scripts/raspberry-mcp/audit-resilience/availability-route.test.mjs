import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {auditSink, installAuditSink, installStdoutGuard, makeAvailabilityRoute, probeOperations, resilientWriteSync} from './availability-route.mjs';

const eagain = () => Object.assign(Error('EAGAIN: resource temporarily unavailable, write'), {code: 'EAGAIN'});
const started = JSON.stringify({time: 't', tool: 'project_read', outcome: 'started'}) + '\n';
const ended = JSON.stringify({time: 't', tool: 'project_read', outcome: 'ok'}) + '\n';

// A full socket is retried and partial writes are completed, byte for byte.
{
  const out = [];
  let calls = 0;
  const write = resilientWriteSync((fd, buf, off, len) => {
    calls++;
    if (calls === 1) throw eagain();
    const n = Math.min(len, 7);
    out.push(buf.subarray(off, off + n));
    return n;
  }, {sleep: () => {}});
  assert.equal(write(2, started), Buffer.byteLength(started));
  assert.equal(Buffer.concat(out).toString(), started);
}
// A gate line that never gets through refuses with a static code; other lines are dropped, never thrown.
{
  let t = 0;
  const write = resilientWriteSync(() => { throw eagain(); }, {sleep: () => { t += 25; }, now: () => t});
  assert.throws(() => write(2, started), {message: 'audit_sink_unavailable'});
  const before = auditSink.dropped;
  assert.equal(write(2, ended), 0);
  assert.equal(auditSink.dropped, before + 1);
  assert.ok(t >= 1000);
}
// Other descriptors and call shapes pass through untouched.
{
  const seen = [];
  const write = resilientWriteSync((...a) => { seen.push(a); return 1; });
  write(1, 'x');
  write(2, Buffer.from('y'));
  assert.deepEqual(seen.map(a => a[0]), [1, 2]);
}
// Installing twice wraps once.
{
  const target = {writeSync: () => 0};
  assert.equal(installAuditSink(target), true);
  assert.equal(installAuditSink(target), false);
}

// A client that closed first ends the instance cleanly with one audit line; other stdout errors still throw.
{
  const lines = [];
  const proc = {stdout: new EventEmitter(), exitCode: undefined, exit(code) { this.exitCode = code; }};
  assert.equal(installStdoutGuard(proc, line => lines.push(JSON.parse(line))), true);
  assert.equal(installStdoutGuard(proc, () => {}), false);
  const before = auditSink.peerClosed;
  proc.stdout.emit('error', Object.assign(Error('write EPIPE'), {code: 'EPIPE'}));
  assert.equal(proc.exitCode, 0);
  assert.equal(auditSink.peerClosed, before + 1);
  assert.deepEqual([lines[0].tool, lines[0].outcome], ['none', 'peer_closed']);
  assert.throws(() => proc.stdout.emit('error', Object.assign(Error('EIO'), {code: 'EIO'})), {message: 'EIO'});
}

// Route: a plain refusal and an observation diagnostic are narrowed; everything else is untouched.
const reply = result => async q => ({jsonrpc: '2.0', id: q.id, result});
const call = {jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'project_read', arguments: {}}};
{
  const r = await makeAvailabilityRoute(reply({isError: true, content: [{type: 'text', text: 'operation_unavailable'}]}),
    async () => 'operation_broker_refused')(call);
  assert.deepEqual(r.result, {isError: true, content: [{type: 'text', text: 'operation_broker_refused'}]});
}
{
  const diag = {state: 'unknown', reason: 'operation_unavailable', collection_error: 'operation_unavailable',
    reason_class: 'unclassified_code', source: 'mcp.project_read', automatic_retry: false};
  const r = await makeAvailabilityRoute(reply({content: [{type: 'text', text: JSON.stringify(diag)}], structuredContent: diag}),
    async () => 'operation_broker_unreachable')(call);
  assert.equal(r.result.structuredContent.reason, 'operation_broker_unreachable');
  assert.equal(r.result.structuredContent.state, 'unavailable');
  assert.equal(r.result.structuredContent.automatic_retry, false);
  assert.deepEqual(JSON.parse(r.result.content[0].text), r.result.structuredContent);
  const audit = {...diag, reason: 'audit_sink_unavailable', collection_error: 'audit_sink_unavailable'};
  let probed = false;
  const a = await makeAvailabilityRoute(reply({structuredContent: audit, content: []}), async () => { probed = true; })(call);
  assert.equal(a.result.structuredContent.state, 'unavailable');
  assert.equal(a.result.structuredContent.reason_class, 'classified');
  assert.equal(probed, false);
}
{
  const ok = {content: [{type: 'text', text: '{}'}], structuredContent: {text: 'x', reason: 'operation_unavailable'}};
  const r = await makeAvailabilityRoute(reply(ok), async () => assert.fail('no probe'))(call);
  assert.equal(r.result, ok);
  const list = await makeAvailabilityRoute(async () => ({result: {tools: []}}))({method: 'tools/list'});
  assert.deepEqual(list, {result: {tools: []}});
}
// Busy: a failure while another call of the same connection is in flight is operation_broker_busy,
// a lone failure is still probed, and calls that only follow each other never count as overlapping.
{
  let release;
  const gate = new Promise(r => { release = r; });
  const failing = {isError: true, content: [{type: 'text', text: 'operation_unavailable'}]};
  let first = true;
  const route = makeAvailabilityRoute(async q => {
    if (first) { first = false; await gate; return {jsonrpc: '2.0', id: q.id, result: {content: [{type: 'text', text: '{}'}]}}; }
    return {jsonrpc: '2.0', id: q.id, result: failing};
  }, async () => 'operation_broker_refused');
  const slow = route({...call, id: 7});
  const busy = await route({...call, id: 8});
  assert.deepEqual(busy.result.content, [{type: 'text', text: 'operation_broker_busy'}]);
  release();
  await slow;
  const lone = await route({...call, id: 9});
  assert.deepEqual(lone.result.content, [{type: 'text', text: 'operation_broker_refused'}]);
  const diag = {state: 'unknown', reason: 'operation_unavailable', source: 'mcp.project_read'};
  let hold;
  const held = new Promise(r => { hold = r; });
  let n = 0;
  const r2 = makeAvailabilityRoute(async () => (n++ === 0 ? (await held, {result: {content: []}})
    : {result: {structuredContent: diag, content: []}}), async () => 'operation_broker_refused');
  const pending = r2(call);
  const b = await r2(call);
  assert.equal(b.result.structuredContent.reason, 'operation_broker_busy');
  assert.equal(b.result.structuredContent.reason_class, 'classified');
  hold(); await pending;
}
// Record tools: a lone refusal of operation_status/change_validate with a well-formed change_id names the
// unknown-or-busy cause; a malformed id, an unreachable broker and other tools keep the generic codes.
{
  const failing = reply({isError: true, content: [{type: 'text', text: 'operation_unavailable'}]});
  const status = id => ({...call, params: {name: 'operation_status', arguments: {host: 'raspberry', change_id: id}}});
  const id = 'a'.repeat(32);
  const refused = makeAvailabilityRoute(failing, async () => 'operation_broker_refused');
  // operation_status answers without isError, so ChatGPT does not replace the cause with INVALID_ARGUMENT.
  const looked = (await refused(status(id))).result;
  assert.equal(looked.isError, undefined);
  assert.deepEqual(looked.structuredContent, {state: 'not_found_or_busy', tool: 'operation_status', change_id: id,
    reason: 'operation_id_unknown_or_broker_busy', record_found: false, absence_proven: false, effect: 'none',
    automatic_retry: false,
    meaning: 'no readable record for this change_id now: unknown or expired id, or another connection held the broker',
    next_step: 'check_the_change_id_then_call_once_more', collection_error: null});
  assert.deepEqual(JSON.parse(looked.content[0].text), looked.structuredContent);
  const validate = {...call, params: {name: 'change_validate', arguments: {host: 'raspberry', change_id: id}}};
  assert.deepEqual((await refused(validate)).result.content, [{type: 'text', text: 'operation_id_unknown_or_broker_busy'}]);
  assert.deepEqual((await refused(status('xyz'))).result.content, [{type: 'text', text: 'operation_broker_refused'}]);
  assert.deepEqual((await refused(call)).result.content, [{type: 'text', text: 'operation_broker_refused'}]);
  const down = makeAvailabilityRoute(failing, async () => 'operation_broker_unreachable');
  assert.deepEqual((await down(status(id))).result.content, [{type: 'text', text: 'operation_broker_unreachable'}]);
}
// Probe: a listening socket is "refused" (reachable), a missing one "unreachable".
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avail-'));
  const sock = path.join(dir, 's.sock');
  const server = net.createServer(c => c.end()).listen(sock);
  await new Promise(r => server.once('listening', r));
  assert.equal(await probeOperations(sock), 'operation_broker_refused');
  server.close();
  assert.equal(await probeOperations(path.join(dir, 'missing.sock')), 'operation_broker_unreachable');
  fs.rmSync(dir, {recursive: true, force: true});
}
console.log('availability route: all groups passed');
