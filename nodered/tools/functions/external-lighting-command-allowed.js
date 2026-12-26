const data = msg._external_command;
const testMode = data.test_mode === true;
const settleSeconds = Number(data.policy.confirmation_settle_seconds);
const windowSeconds = Number(data.policy.confirmation_window_seconds);
if (!Number.isInteger(settleSeconds) || settleSeconds < 1 || settleSeconds > 30 ||
    !Number.isInteger(windowSeconds) || windowSeconds <= settleSeconds || windowSeconds > 300 ||
    !['on', 'off'].includes(msg.expected_state) ||
    typeof msg._msgid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(msg._msgid)) {
    node.error('external_lighting_confirmation_policy_or_identity_missing', { _global_observer_test: testMode, payload: { test_mode: testMode } });
    return null;
}
msg.delay = settleSeconds * 1000;
msg.external_issued_at = Date.now();
msg.external_operation_id = msg._msgid;
msg.external_verify_after = msg.external_issued_at + msg.delay;
msg.external_expires_at = msg.external_issued_at + windowSeconds * 1000;
msg.external_confirmation_scope = testMode ? 'test' : 'production';
const epochKey = 'external_confirmation_epoch_v2' + (testMode ? '__test' : '');
let epoch = flow.get(epochKey, 'memoryOnly');
if (typeof epoch !== 'string') {
    epoch = `${msg.external_issued_at}:${msg.external_operation_id}`;
    flow.set(epochKey, epoch, 'memoryOnly');
}
// The trigger is recorded so a reader can tell sunset/sunrise from a manual command; anything else is
// kept as "unrecorded" instead of guessed. Test commands are always "test".
const TRIGGERS = ['manual', 'sunset', 'sunrise'];
const trigger = testMode ? 'test' : (TRIGGERS.includes(msg.source) ? msg.source : 'unrecorded');
const sunset = msg.source === 'sunset' && msg.external_lighting_recovery_confirmed !== true;
const voice = msg.source === 'manual' && msg.voice_request === true;
const announcement = { ...(sunset ? { sunset_announcement: true } : {}), ...(voice ? { voice_request: true } : {}) };
const pending = { version: 2, expected: msg.expected_state, issued_at: msg.external_issued_at,
    verify_after: msg.external_verify_after, expires_at: msg.external_expires_at,
    operation_id: msg.external_operation_id, runtime_epoch: epoch, trigger, ...announcement };
if (testMode) flow.set('external_pending_v1__test', pending);
else flow.set('external_pending_v1', pending, 'persistent');
// Durable record of the last command for read-only audits: confirmation closes the pending expectation,
// this record stays until the next command and is never read by the confirmation lifecycle.
// expires_at and runtime_epoch let the per-target result close by its deadline or after a restart.
const lastOperation = { version: 1, operation_id: msg.external_operation_id, issued_at: msg.external_issued_at,
    expected: msg.expected_state, trigger, expires_at: msg.external_expires_at, runtime_epoch: epoch,
    ...announcement };
const schedule = flow.get('external_schedule', 'memoryOnly');
if (Array.isArray(schedule) && schedule.includes(msg.source) && !msg.external_lighting_recovery_confirmed &&
    !Object.keys(flow.get('external_collection_down' + (testMode ? '__test' : ''), 'memoryOnly') ?? {}).length &&
    !msg.retain && !msg.dup && (testMode || data.zigbee_state === 'online')) {
    // One occurrence per local solar slot, even with a new MQTT/HA message id.
    const day = new Date(msg.external_issued_at).toLocaleDateString('sv-SE');
    lastOperation.slot = testMode ? msg.external_operation_id : day + '_' + msg.source;
    lastOperation.limit = [null, 3, 4][schedule.length] ?? null;
    lastOperation.loss = flow.get('external_observation_loss' + (testMode ? '__test' : ''), 'memoryOnly') ?? 0;
}
if (testMode) flow.set('external_last_operation_v1__test', lastOperation);
else flow.set('external_last_operation_v1', lastOperation, 'persistent');
delete msg.reset;
return msg;
