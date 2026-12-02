// Run contract: one outcome per attempt, kept apart from service liveness.
// run_state is not retained, so HA expire_after marks a silent flow unavailable.
const s = msg.storage;
const state = s.state;
const outcome = { ok: "succeeded", retrying: "retrying", read_error: "failed" }[state.collectionStatus];
state.lastRunAttemptAt = s.now;
s.run_mqtt = s.testMode ? [] : [
    { topic: "smart_home/raspberry/storage/run_attributes", retain: true, payload: JSON.stringify({
        outcome, last_attempt_at: new Date(s.now).toISOString(),
        last_success_at: Number.isFinite(state.lastValidReadAt) ? new Date(state.lastValidReadAt).toISOString() : null,
        consecutive_failures: Number(state.collectionFailureCount || 0),
        stale_after_min: msg.policy.run_stale_after_min }) },
    { topic: "smart_home/raspberry/storage/run_state", payload: outcome, retain: false }
];
return msg;
