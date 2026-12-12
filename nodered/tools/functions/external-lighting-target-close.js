// Closes the per-target result of the last command exactly once: when every target answered, at the end of the
// confirmation window, or on the first start after a restart that lost the live window. A radio failure opens one
// deduplicated notice; a later command confirmed by those targets dismisses it. The command is never repeated.
const TARGETS = { lampada_varanda: 'varanda', lampadas_garagem: 'garagem', refletores_jardim: 'jardim', abajour_sala_de_estar: 'abajur' };
const CAUSES = { nwk_no_route: 'sem rota na rede Zigbee', mac_no_ack: 'o aparelho não respondeu',
    mac_channel_access_failure: 'canal de rádio ocupado', delivery_failed: 'entrega falhou', timeout: 'tempo esgotado',
    command_failed_unclassified: 'falha não classificada' };
const testMode = msg._external_lighting_test === true;
const suffix = testMode ? '__test' : '';
const store = testMode ? undefined : 'persistent';
const get = key => flow.get(key + suffix, store);
const put = (key, value) => flow.set(key + suffix, value, store);
const reason = msg.external_close_reason;
if (!['all_targets_concluded', 'deadline', 'runtime_restarted'].includes(reason)) return null;
// The durable last-operation record (since 05/12/2026) or, for commands issued before it existed, the pending
// expectation: the newer of the two is the operation to judge.
const last = ['external_last_operation_v1', 'external_pending_v1'].map(get).filter(v => v && typeof v.operation_id === 'string' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(v.operation_id) && ['on', 'off'].includes(v.expected) && Number.isFinite(v.issued_at))
    .sort((a, b) => b.issued_at - a.issued_at)[0];
if (!last) return null;
const expiresAt = Number.isFinite(last.expires_at) ? last.expires_at : last.issued_at + 60000;
if (get('external_operation_result_v1')?.operation_id === last.operation_id) return null;
if (reason !== 'runtime_restarted' && msg.external_operation_id !== last.operation_id) return null;
const now = Date.now();
const epoch = flow.get('external_confirmation_epoch_v2' + suffix, 'memoryOnly');
if (reason === 'runtime_restarted') {
    // A window still live in this runtime closes by its own deadline; records from before the restart close now.
    if (typeof epoch === 'string' && last.runtime_epoch === epoch && now < expiresAt) return null;
}
const evidence = get('external_target_evidence_v1');
const zigbee = evidence?.operation_id === last.operation_id ? evidence.targets ?? {} : {};
const ha = get('external_ha_observation_v1');
const reports = ha?.operation_id === last.operation_id ? ha.devices ?? {} : {};
const targets = Object.entries(TARGETS).map(([id, label]) => {
    const z = zigbee[id] ?? {};
    const [verdict, why] = z.reported === last.expected ? ['confirmed', 'zigbee_reported_expected_state_after_command']
        : z.failure ? ['failed', 'command_failed_at_radio']
        : z.reported ? ['mismatch', 'zigbee_reported_opposite_state']
        : reports[id] === 'confirmed' ? ['confirmed', 'home_assistant_fresh_report_matches']
        : reports[id] === 'mismatch' ? ['mismatch', 'home_assistant_fresh_report_differs']
        : ['no_report', 'no_zigbee_or_fresh_home_assistant_report_in_window'];
    return { id, label, verdict, reason: why, failure_code: z.failure ?? null,
        reported: z.reported ?? null, reported_at: z.reported_at ?? null, failure_at: z.failure_at ?? null };
});
const failed = targets.filter(t => t.verdict === 'failed');
const outcome = failed.length ? 'target_failure' : targets.some(t => t.verdict === 'mismatch') ? 'target_mismatch'
    : targets.every(t => t.verdict === 'confirmed') ? 'all_confirmed' : 'partial_evidence';
const pending = get('external_pending_v1');
if (pending?.operation_id === last.operation_id) {
    put('external_pending_v1', null);
    put('external_confirmation_expectation_v2', { version: 2, operation_id: last.operation_id,
        status: 'closed_by_target_result', reason, closed_at: now });
}
const result = { version: 1, operation_id: last.operation_id, issued_at: last.issued_at, expected: last.expected,
    trigger: last.trigger ?? null, closed_at: now, close_reason: reason, outcome, targets, command_repeated: false,
    notice: 'none' };
const incident = get('external_target_incident_v1');
const signature = failed.map(t => `${t.id}:${t.failure_code}`).join('|');
const intention = last.expected === 'on' ? 'ligar' : 'desligar';
let alert = null;
if (failed.length) {
    const duplicate = incident?.open === true && incident.signature === signature && incident.expected === last.expected;
    put('external_target_incident_v1', { version: 1, open: true, signature, expected: last.expected,
        targets: failed.map(t => t.id), opened_at: duplicate ? incident.opened_at : now, last_operation_id: last.operation_id });
    result.notice = duplicate ? 'duplicate_of_open_incident' : 'failure_notice';
    if (!duplicate) {
        const names = failed.map(t => `${t.label} (${CAUSES[t.failure_code] ?? CAUSES.command_failed_unclassified})`).join(', ');
        const ok = targets.filter(t => t.verdict === 'confirmed').map(t => t.label);
        alert = { title: (testMode ? 'TESTE — ' : '') + 'Iluminação externa: lâmpada sem confirmação',
            message: `${testMode ? 'TESTE: ' : ''}Comando de ${intention}: ${names} não ${failed.length > 1 ? 'confirmaram' : 'confirmou'}` +
                ` no rádio Zigbee.${ok.length ? ` Confirmaram: ${ok.join(', ')}.` : ''} O comando não foi repetido;` +
                ' verifique o aparelho e a rota Zigbee.' };
        alert = { _global_observer_test: testMode, observer_now: now,
            external_target_notice: { expected: last.expected, targets },
            payload: { test_mode: testMode, observer_kind: 'external_lighting_target_failure', incident_key: 'exterior_light_targets',
                persistent_notification_operation: 'create', mobile_notification: true, recovery: false,
                first_detected_at: new Date(now).toISOString(), policy_decided_at: new Date(now).toISOString(),
                source_observed_at: new Date(Math.min(...failed.map(t => t.failure_at ?? now))).toISOString(),
                source_time_kind: 'flow_receipt_of_bridge_log' },
            alert };
    }
} else if (incident?.open === true && incident.targets?.length &&
    incident.targets.every(id => targets.find(t => t.id === id)?.verdict === 'confirmed')) {
    // Resolved condition: dismiss the notice, never a persistent "recovered" notice.
    put('external_target_incident_v1', { ...incident, open: false, closed_at: now, closed_by_operation_id: last.operation_id });
    result.notice = 'dismissed_after_targets_confirmed';
    alert = { _global_observer_test: testMode, observer_now: now,
        payload: { test_mode: testMode, observer_kind: 'domain_recovery', persistent_incident_kind: 'external_lighting_target_failure',
            persistent_notification_operation: 'dismiss', mobile_notification: false, incident_key: 'exterior_light_targets',
            resolution: 'later_command_confirmed_by_targets' },
        alert: { title: 'Iluminação externa confirmada', message: 'Um comando posterior foi confirmado pelas lâmpadas que tinham falhado.' } };
}
put('external_operation_result_v1', result);
node.status({ fill: failed.length ? 'red' : outcome === 'all_confirmed' ? 'green' : 'yellow', shape: 'dot',
    text: `${testMode ? 'TESTE: ' : ''}${outcome} (${reason})` });
const sunset = last.sunset_announcement === true && last.expected === 'on' && reason !== 'runtime_restarted' &&
    typeof epoch === 'string' && last.runtime_epoch === epoch
    ? { _external_lighting_test: testMode, external_sunset_result: result }
    : null;
return alert || sunset ? [alert, sunset] : null;
