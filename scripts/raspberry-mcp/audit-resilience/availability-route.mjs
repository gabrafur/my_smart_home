// Frontend resilience for the MCP audit sink and the operations broker. private-content-route.mjs loads this
// module in every MCP connection; the sealed expanded-server.mjs and operations.py stay byte-identical.
//
// 1. The audit line written before each brokered call goes to journald through a non-blocking socket (fd 2).
//    When that socket was full, fs.writeSync threw EAGAIN, the call was refused before the broker ran and the
//    only reason left was operation_unavailable. Writes to fd 2 now wait up to one second and finish partial
//    writes. A gate line (outcome "started") that still fails throws audit_sink_unavailable, so no call runs
//    without its audit line; any other line is dropped and counted rather than throwing from a finally block,
//    which would end the whole connection.
// 2. A remaining operation_unavailable is narrowed by one connect probe to the operations socket:
//    operation_broker_unreachable (no connection now) or operation_broker_refused (reachable now, so the broker
//    was busy with another call or refused without a code). The call itself is never retried.
// 3. The broker takes its lock without waiting, so a call that overlaps another brokered call of the same
//    connection (one frontend process per connection) fails at once with the same operation_unavailable.
//    That case is reported as operation_broker_busy: wait for the other call, then call again once.
//    Overlaps with other connections are not visible here and stay operation_broker_refused.
// 4. operation_status and change_validate load the record of a well-formed change_id. A missing, expired or
//    unreadable record raises an uncoded error inside the sealed broker, which only the anchor-bound chain could
//    code. When this connection had no overlap and the broker is reachable, the refusal of these two tools is
//    reported as operation_id_unknown_or_broker_busy: check the change_id (prepare returns it and it expires
//    after one hour); if it is right, another connection held the broker lock, so call once more.
import fs from 'node:fs';
import net from 'node:net';
import {syncBuiltinESMExports} from 'node:module';

export const OPERATIONS_SOCKET = '/run/raspberry-mcp/operations.sock';
export const auditSink = {retried: 0, dropped: 0, refused: 0, peerClosed: 0};
const WAIT_MS = 1000, STEP_MS = 25;
const pause = new Int32Array(new SharedArrayBuffer(4));
const installed = Symbol.for('raspberry-mcp.resilient-audit-sink');
const guarded = Symbol.for('raspberry-mcp.stdout-peer-closed-guard');

export function resilientWriteSync(original, {sleep = ms => Atomics.wait(pause, 0, 0, ms), now = Date.now} = {}) {
  return function writeSync(fd, data, ...rest) {
    if (fd !== 2 || typeof data !== 'string' || rest.length) return original.call(this, fd, data, ...rest);
    const bytes = Buffer.from(data, 'utf8');
    const deadline = now() + WAIT_MS;
    let done = 0;
    while (done < bytes.length) {
      try {
        done += original.call(this, fd, bytes, done, bytes.length - done);
      } catch (error) {
        if (error?.code === 'EAGAIN' && now() < deadline) {
          auditSink.retried++;
          sleep(STEP_MS);
          continue;
        }
        if (data.includes('"outcome":"started"')) {
          auditSink.refused++;
          throw Error('audit_sink_unavailable');
        }
        auditSink.dropped++;
        return done;
      }
    }
    return done;
  };
}

export function installAuditSink(target = fs) {
  if (target === fs) installStdoutGuard();
  if (target.writeSync[installed]) return false;
  const wrapped = resilientWriteSync(target.writeSync);
  wrapped[installed] = true;
  target.writeSync = wrapped;
  if (target === fs) syncBuiltinESMExports();
  return true;
}

// 6. The sealed entry writes each reply to stdout without an 'error' listener. When the client gave up
//    first (a slow initialize under load, 02/12/2026 23:24 UTC), the write failed with EPIPE, the unhandled
//    'error' event ended the instance with status 1 and systemd counted a failed connection. A closed peer can
//    receive nothing more and the entry loop runs one request at a time, so no call is in flight while it
//    writes: the guard records one audit line and ends the instance cleanly. Any other stdout error is
//    rethrown unchanged.
export function installStdoutGuard(proc = process, write = line => fs.writeSync(2, line)) {
  if (proc.stdout[guarded]) return false;
  proc.stdout[guarded] = true;
  proc.stdout.on('error', error => {
    if (error?.code !== 'EPIPE' && error?.code !== 'ERR_STREAM_DESTROYED') throw error;
    auditSink.peerClosed++;
    try { write(JSON.stringify({time: new Date().toISOString(), tool: 'none', outcome: 'peer_closed'}) + '\n'); } catch {}
    proc.exit(0);
  });
  return true;
}

export function probeOperations(path = OPERATIONS_SOCKET, timeoutMs = 2000) {
  return new Promise(resolve => {
    let settled = false;
    const c = net.createConnection({path});
    const finish = code => { if (settled) return; settled = true; clearTimeout(timer); c.destroy(); resolve(code); };
    const timer = setTimeout(() => finish('operation_broker_unreachable'), timeoutMs);
    c.once('connect', () => { c.end(); finish('operation_broker_refused'); });
    c.once('error', () => finish('operation_broker_unreachable'));
  });
}

const plain = x => x !== null && typeof x === 'object' && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
const NARROWED = new Set(['operation_broker_unreachable', 'operation_broker_refused', 'operation_broker_busy',
  'operation_id_unknown_or_broker_busy', 'audit_sink_unavailable']);
const RECORD_TOOLS = new Set(['operation_status', 'change_validate']);
const recordCall = q => RECORD_TOOLS.has(q?.params?.name) && /^[a-f0-9]{32}$/.test(q?.params?.arguments?.change_id ?? '');

// 5. ChatGPT shows every isError reply as a bare INVALID_ARGUMENT and drops its text (Eva test EVA-MCP-20261202-A,
//    03/12/2026), so the code of item 4 never reached Eva. operation_status is a lookup with no effect: its
//    unknown-or-busy answer is returned as a normal result that names the cause and proves nothing about absence.
//    change_validate and every other refusal stay errors.
function lookupAnswer(response, q, code) {
  const value = {state: 'not_found_or_busy', tool: 'operation_status', change_id: q.params.arguments.change_id,
    reason: code, record_found: false, absence_proven: false, effect: 'none', automatic_retry: false,
    meaning: 'no readable record for this change_id now: unknown or expired id, or another connection held the broker',
    next_step: 'check_the_change_id_then_call_once_more', collection_error: null};
  return {...response, result: {content: [{type: 'text', text: JSON.stringify(value)}], structuredContent: value}};
}

export function makeAvailabilityRoute(prior, probe = probeOperations) {
  const active = new Set();
  return async (q, ...rest) => {
    const call = {overlapped: false};
    if (q?.method === 'tools/call') {
      for (const other of active) other.overlapped = true;
      call.overlapped = active.size > 0;
      active.add(call);
    }
    let response;
    try {
      response = await prior(q, ...rest);
    } finally {
      active.delete(call);
    }
    const narrow = async () => {
      if (call.overlapped) return 'operation_broker_busy';
      const code = await probe();
      return code === 'operation_broker_refused' && recordCall(q) ? 'operation_id_unknown_or_broker_busy' : code;
    };
    const result = response?.result;
    if (q?.method !== 'tools/call' || !plain(result)) return response;
    const entry = result.content?.[0];
    const value = result.structuredContent;
    // Plain refusal text (tools outside the observation route).
    if (result.isError === true && result.content?.length === 1 && entry?.type === 'text' && entry.text === 'operation_unavailable') {
      const code = await narrow();
      if (code === 'operation_id_unknown_or_broker_busy' && q.params.name === 'operation_status') return lookupAnswer(response, q, code);
      return {...response, result: {...result, content: [{type: 'text', text: code}]}};
    }
    // Diagnostic built by observation-route.mjs (project_read, codex_task_status, ...).
    if (plain(value) && typeof value.source === 'string' && value.source.startsWith('mcp.')
        && ['operation_unavailable', 'audit_sink_unavailable'].includes(value.reason)) {
      const code = value.reason === 'operation_unavailable' ? await narrow() : value.reason;
      if (!NARROWED.has(code)) return response;
      const next = {...value, state: 'unavailable', reason: code, collection_error: code, reason_class: 'classified'};
      return {...response, result: {...result, content: [{type: 'text', text: JSON.stringify(next)}], structuredContent: next}};
    }
    return response;
  };
}
