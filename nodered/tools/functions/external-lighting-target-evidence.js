// Zigbee2MQTT facts for the last command only, inside its confirmation window: a state report of a target or a
// 'set' the bridge logged as failed. Retained messages and other devices are ignored; nothing is sent to a device.
const TARGETS = ['lampada_varanda', 'lampadas_garagem', 'refletores_jardim', 'abajour_sala_de_estar'];
const CODES = [['NWK_NO_ROUTE', 'nwk_no_route'], ['MAC_NO_ACK', 'mac_no_ack'], ['MAC_CHANNEL_ACCESS_FAILURE', 'mac_channel_access_failure'],
    ['Delivery failed', 'delivery_failed'], ['Timeout', 'timeout']];
const testMode = msg._external_lighting_test === true;
if (msg.retain !== false || msg.dup || msg.properties?.messageExpiryInterval === 0) return null;
const suffix = testMode ? '__test' : '';
const store = testMode ? undefined : 'persistent';
const get = key => flow.get(key + suffix, store);
let payload = msg.payload;
if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch { return null; } }
const topic = String(msg.topic ?? '');
const announce = topic === 'zigbee2mqtt/bridge/event' && payload?.type === 'device_announce';
const deviceId = announce ? payload.data?.friendly_name : topic.split('/')[1];
const seen = typeof payload?.last_seen === 'number' ? payload.last_seen : Date.parse(payload?.last_seen);
const stamp = payload?.data?.last_seen ?? payload?.timestamp;
const contact = announce ? (stamp == null ? Date.now() : typeof stamp === 'number' ? stamp : Date.parse(stamp)) : seen;
if (msg.retain === false && TARGETS.includes(deviceId) && (announce ||
    (topic === 'zigbee2mqtt/' + deviceId && Number.isFinite(payload?.linkquality) && payload.linkquality >= 0 &&
        payload.linkquality <= 255 && Number.isFinite(seen)))) {
    const row = get('external_service_v1')?.devices?.[deviceId];
    if (row?.state === 'out_of_service' && contact > row.entered_at && contact <= Date.now())
        return { _external_lighting_test: testMode, external_contact: { id: deviceId, at: contact,
            source: announce ? 'device_announce' : 'zigbee_last_seen' } };
}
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
let target, fact;
if (topic === 'zigbee2mqtt/bridge/logging') {
    const text = String(payload?.message ?? '');
    const failed = text.match(/Publish 'set' 'state' to '([A-Za-z0-9_-]{1,64})' failed/);
    if (!failed || !['error', 'warning', 'warn'].includes(String(payload?.level ?? '').toLowerCase())) return null;
    const direction = text.match(/\bgenOnOff\.(on|off)\(/)?.[1];
    if (direction && direction !== last.expected) return null;
    target = failed[1];
    fact = { failure: CODES.find(([marker]) => text.includes(marker))?.[1] ?? 'command_failed_unclassified' };
} else {
    const device = topic.match(/^zigbee2mqtt\/([A-Za-z0-9_-]{1,64})$/);
    const state = typeof payload?.state === 'string' ? payload.state.toLowerCase() : null;
    if (payload?.last_seen != null && !(seen > last.issued_at && seen <= now)) return null;
    if (!device || !['on', 'off'].includes(state)) return null;
    target = device[1];
    fact = { reported: state };
}
if (!TARGETS.includes(target)) return null;
let evidence = get('external_target_evidence_v1');
if (evidence?.operation_id !== last.operation_id) evidence = { version: 1, operation_id: last.operation_id, targets: {} };
if (msg.retain === false && (fact.reported || fact.failure !== 'command_failed_unclassified'))
    evidence.live_at = now;
const row = evidence.targets[target] ?? {};
if (fact.reported && !row.reported) Object.assign(row, { reported: fact.reported, reported_at: now });
if (fact.failure && !row.failure) Object.assign(row, { failure: fact.failure, failure_at: now });
evidence.targets[target] = row;
flow.set('external_target_evidence_v1' + suffix, evidence, store);
node.status({ fill: fact.failure ? 'yellow' : 'green', shape: 'dot', text: `${testMode ? 'TESTE: ' : ''}${target}: ${fact.failure ?? fact.reported}` });
// Every target answered (report or radio failure): the result can close before the deadline.
if (!TARGETS.every(id => evidence.targets[id]?.reported || evidence.targets[id]?.failure)) return null;
return { _external_lighting_test: testMode, external_close_reason: 'all_targets_concluded', external_operation_id: last.operation_id };
