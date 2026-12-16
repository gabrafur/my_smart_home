// Normalize current-window facts before the sole episode writer.
if (msg.external_contact) return msg;
const TARGETS = { lampada_varanda: 'varanda', lampadas_garagem: 'garagem', refletores_jardim: 'jardim', abajour_sala_de_estar: 'abajur' };
const testMode = msg._external_lighting_test === true;
const suffix = testMode ? '__test' : '';
const store = testMode ? undefined : 'persistent';
const get = key => flow.get(key + suffix, store);
const now = Date.now();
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

if (reason === 'deadline' && now < expiresAt) return null;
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
const live = reason !== 'runtime_restarted' && typeof epoch === 'string' && last.runtime_epoch === epoch;
const healthy = live && last.slot && [3, 4].includes(last.limit) &&
    (testMode || flow.get('external_lighting_zigbee_state') === 'online') &&
    last.loss === (flow.get('external_observation_loss' + suffix, 'memoryOnly') ?? 0) &&
    evidence?.operation_id === last.operation_id && evidence.live_at >= last.issued_at && evidence.live_at <= expiresAt;
msg.external_verdict = { last, targets, reason, live, healthy: Boolean(healthy) };
return msg;
