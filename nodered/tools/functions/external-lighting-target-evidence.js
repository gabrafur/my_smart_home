// Zigbee2MQTT facts for the last command only, inside its confirmation window: a state report of a target or a
// 'set' the bridge logged as failed. Retained messages and other devices are ignored; nothing is sent to a device.
const TARGETS = ['lampada_varanda', 'lampadas_garagem', 'refletores_jardim', 'abajour_sala_de_estar'];
const CODES = [['NWK_NO_ROUTE', 'nwk_no_route'], ['MAC_NO_ACK', 'mac_no_ack'], ['MAC_CHANNEL_ACCESS_FAILURE', 'mac_channel_access_failure'],
    ['Delivery failed', 'delivery_failed'], ['Timeout', 'timeout']];
const testMode = msg._external_lighting_test === true;
if (msg.retain === true) return null;
const suffix = testMode ? '__test' : '';
const store = testMode ? undefined : 'persistent';
const get = key => flow.get(key + suffix, store);
// The durable last-operation record (since 05/12/2026) or, for commands issued before it existed, the pending
// expectation: the newer of the two is the operation to judge.
const last = ['external_last_operation_v1', 'external_pending_v1'].map(get).filter(v => v && typeof v.operation_id === 'string' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(v.operation_id) && ['on', 'off'].includes(v.expected) && Number.isFinite(v.issued_at))
    .sort((a, b) => b.issued_at - a.issued_at)[0];
if (!last) return null;
const expiresAt = Number.isFinite(last.expires_at) ? last.expires_at : last.issued_at + 60000;
if (get('external_operation_result_v1')?.operation_id === last.operation_id) return null;
const now = Date.now();
if (now < last.issued_at || now > expiresAt) return null;
let payload = msg.payload;
if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch { return null; } }
const topic = String(msg.topic ?? '');
let target, fact;
if (topic === 'zigbee2mqtt/bridge/logging') {
    const text = String(payload?.message ?? '');
    const failed = text.match(/Publish 'set' 'state' to '([A-Za-z0-9_-]{1,64})' failed/);
    if (!failed || !['error', 'warning', 'warn'].includes(String(payload?.level ?? '').toLowerCase())) return null;
    target = failed[1];
    fact = { failure: CODES.find(([marker]) => text.includes(marker))?.[1] ?? 'command_failed_unclassified' };
} else {
    const device = topic.match(/^zigbee2mqtt\/([A-Za-z0-9_-]{1,64})$/);
    const state = typeof payload?.state === 'string' ? payload.state.toLowerCase() : null;
    if (!device || !['on', 'off'].includes(state)) return null;
    target = device[1];
    fact = { reported: state };
}
if (!TARGETS.includes(target)) return null;
let evidence = get('external_target_evidence_v1');
if (evidence?.operation_id !== last.operation_id) evidence = { version: 1, operation_id: last.operation_id, targets: {} };
const row = evidence.targets[target] ?? {};
if (fact.reported && !row.reported) Object.assign(row, { reported: fact.reported, reported_at: now });
if (fact.failure && !row.failure) Object.assign(row, { failure: fact.failure, failure_at: now });
evidence.targets[target] = row;
flow.set('external_target_evidence_v1' + suffix, evidence, store);
node.status({ fill: fact.failure ? 'red' : 'green', shape: 'dot', text: `${testMode ? 'TESTE: ' : ''}${target}: ${fact.failure ?? fact.reported}` });
// Every target answered (report or radio failure): the result can close before the deadline.
if (!TARGETS.every(id => evidence.targets[id]?.reported || evidence.targets[id]?.failure)) return null;
return { _external_lighting_test: testMode, external_close_reason: 'all_targets_concluded', external_operation_id: last.operation_id };
