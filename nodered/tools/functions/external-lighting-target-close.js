// One writer for the operation and the device episode journal. No commands.
const TARGETS = { lampada_varanda: 'varanda', lampadas_garagem: 'garagem', refletores_jardim: 'jardim', abajour_sala_de_estar: 'abajur' };
const testMode = msg._external_lighting_test === true;
const suffix = testMode ? '__test' : '';
const store = testMode ? undefined : 'persistent';
const get = key => flow.get(key + suffix, store);
const put = (key, value) => flow.set(key + suffix, value, store);
const now = Date.now();
const book = get('external_service_v1') ?? { version: 1, devices: {}, events: [] };
const alerts = [];
function transition(id, row, state, source, at) {
    row.state = state;
    row.source = source;
    const entering = state === 'out_of_service';
    if (entering) { row.entered_at = now; row.returned_at = null; }
    else { row.returned_at = at; row.count = 0; }
    const event = { id, episode_id: row.episode_id, state, source, at, recorded_at: now };
    book.events = [...book.events, event].slice(-32);
    const key = 'external_lighting_mutes' + suffix;
    const index = global.get(key, 'memoryOnly') ?? {};
    index[id] = { since: row.entered_at, until: row.returned_at };
    global.set(key, index, 'memoryOnly');
    return event;
}
function notice(id, kind, at, code = null, event = null) {
    const dismiss = kind === 'returned' || kind === 'confirmed';
    const clock = new Date(now).toISOString();
    alerts.push({ _global_observer_test: testMode, observer_now: now,
        external_target_notice: { id, label: TARGETS[id], kind, code, event },
        payload: { test_mode: testMode, observer_kind: dismiss ? 'domain_recovery' : 'external_lighting_target_failure',
            persistent_incident_kind: 'external_lighting_target_failure', incident_key: 'exterior_light_' + id,
            persistent_notification_operation: dismiss ? 'dismiss' : 'create', mobile_notification: kind !== 'confirmed',
            recovery: dismiss, first_detected_at: clock, policy_decided_at: clock,
            source_observed_at: new Date(at).toISOString(), source_time_kind: code && code !== 'no_response' ? 'flow_receipt_of_bridge_log' : 'unknown' },
        alert: { audience: 'owner' } });
}
const contact = msg.external_contact;
if (contact) {
    const row = book.devices[contact.id];
    if (!Object.hasOwn(TARGETS, contact.id) || row?.state !== 'out_of_service' ||
        !['device_announce', 'zigbee_last_seen'].includes(contact.source) ||
        !(contact.at > row.entered_at && contact.at <= now)) return null;
    const event = transition(contact.id, row, 'active', contact.source, contact.at);
    put('external_service_v1', book);
    notice(contact.id, 'returned', contact.at, null, event);
    return [alerts[0], null];
}
const { last, targets, reason, live, healthy } = msg.external_verdict;
// A newer command or another close may have won during the wire hop.
if (get('external_operation_result_v1')?.operation_id === last.operation_id ||
    [get('external_last_operation_v1'), get('external_pending_v1')].some(op =>
        op && op.operation_id !== last.operation_id && op.issued_at >= last.issued_at)) return null;
const failures = [];
let duplicate = false;
for (const t of targets) {
    const row = book.devices[t.id] ??= { state: 'active', count: 0 };
    // A contact in this window only restores network membership.
    if (row.state === 'out_of_service' || row.returned_at >= last.issued_at) {
        t.excluded = true;
        continue;
    }
    if (!live || !last.slot) continue;
    const trigger = last.trigger;
    const daySlot = row.slots?.[trigger];
    if (daySlot === last.slot || row.last_slot === last.slot || row.last_execution === last.operation_id || row.last_issued_at >= last.issued_at) {
        duplicate = true;
        continue;
    }
    row.slots = { ...row.slots, [trigger]: last.slot };
    row.last_slot = last.slot;
    row.last_issued_at = last.issued_at;
    if (!healthy) continue;
    row.limit = last.limit;
    if (t.verdict === 'confirmed') {
        if (row.count) notice(t.id, 'confirmed', now);
        Object.assign(row, { count: 0, state: 'active', source: t.reason, confirmed_at: now });
        continue;
    }
    const missing = t.verdict === 'no_report' && reason === 'deadline';
    if (!missing && !(t.verdict === 'failed' && t.failure_code !== 'command_failed_unclassified')) continue;
    if (!row.count) {
        row.first_failure_at = t.failure_at ?? now;
        row.episode_id = last.operation_id + '_' + t.id;
    }
    row.count++;
    row.last_execution = last.operation_id;
    row.last_failure_at = t.failure_at ?? now;
    row.source = missing ? 'deadline' : 'bridge_logging';
    row.failure_code = t.failure_code ?? 'no_response';
    row.state = 'failing';
    if (row.count >= row.limit) {
        t.excluded = true;
        notice(t.id, 'entered', row.last_failure_at, row.failure_code,
            transition(t.id, row, 'out_of_service', row.source, now));
    } else {
        failures.push(t.id);
        notice(t.id, 'failure', row.last_failure_at, row.failure_code);
    }
}
const active = targets.filter(t => !t.excluded);
const excluded = targets.filter(t => t.excluded);
const confirmed = active.filter(t => t.verdict === 'confirmed');
const summary = { active: active.map(t => t.id), confirmed: confirmed.map(t => t.id), new_failures: failures,
    out_of_service: excluded.filter(t => book.devices[t.id].state === 'out_of_service').map(t => t.id) };
const outcome = failures.length || active.some(t => t.verdict === 'failed') ? 'target_failure'
    : active.some(t => t.verdict === 'mismatch') ? 'target_mismatch'
    : active.length && confirmed.length === active.length ? (excluded.length ? 'active_confirmed' : 'all_confirmed') : 'partial_evidence';
if (live) {
    book.history = [...(book.history ?? []), { operation_id: last.operation_id, at: now, outcome,
        observation_healthy: Boolean(healthy), targets: targets.map(t => ({ id: t.id, verdict: t.verdict,
            failure_code: t.failure_code, excluded: t.excluded === true })) }].slice(-32);
    put('external_service_v1', book);
}
const pending = get('external_pending_v1');
if (pending?.operation_id === last.operation_id) {
    put('external_pending_v1', null);
    put('external_confirmation_expectation_v2', { version: 2, operation_id: last.operation_id,
        status: 'closed_by_target_result', reason, closed_at: now });
}
const result = { version: 1, operation_id: last.operation_id, issued_at: last.issued_at, expected: last.expected,
    trigger: last.trigger ?? null, closed_at: now, close_reason: reason, outcome, targets, command_repeated: false,
    notice: 'none' };
result.summary = summary;
result.observation_healthy = Boolean(healthy);
const incident = get('external_target_incident_v1');
if (healthy && incident?.open && incident.targets?.every(id =>
    targets.some(t => t.id === id && (t.verdict === 'confirmed' || t.excluded || failures.includes(id))))) {
    put('external_target_incident_v1', { ...incident, open: false, closed_at: now });
    notice('targets', 'confirmed', now);
}
result.notice = alerts.some(a => a.external_target_notice.kind === 'entered') ? 'out_of_service'
    : failures.length ? 'failure_notice' : alerts.length ? 'dismissed_after_targets_confirmed'
    : duplicate ? 'duplicate_of_open_incident' : 'none';
const alert = alerts.length > 1 ? alerts : alerts[0] ?? null;
put('external_operation_result_v1', result);
node.status({ fill: failures.length ? 'yellow' : outcome === 'all_confirmed' ? 'green' : 'yellow', shape: 'dot',
    text: `${testMode ? 'TESTE: ' : ''}${outcome} (${reason})` });
const voice = last.voice_request === true;
const sunset = live && (voice || last.sunset_announcement === true && last.expected === 'on')
    ? { _external_lighting_test: testMode, external_sunset_result: result, external_voice_request: voice }
    : null;
return alert || sunset ? [alert, sunset] : null;
