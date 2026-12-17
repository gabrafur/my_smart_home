// Mint one attempt identity before any provider call and open its lease.
// The attempt record is the single source of truth for the notice of this
// attempt; the monitor appends Node-RED and Home Assistant evidence to it.
const TEST_MODE = msg.payload?.test_mode === true;
const STORE = TEST_MODE ? undefined : "persistent";
const KEY = TEST_MODE
    ? "vehicle_primary_remote_attempts_v1__test"
    : "vehicle_primary_remote_attempts_v1";
const KEEP_MAX = 40;

const now = Date.now();
const command = String(msg.payload?.command ?? "").replace(/[^a-z_]/g, "").slice(0, 32) || "unknown";
const random = Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0");
const attemptId = `nr-${now.toString(36)}-${random}`;

const stored = flow.get(KEY, STORE);
const ledger = stored?.version === 1 && stored.attempts && typeof stored.attempts === "object"
    ? stored : { version: 1, attempts: {}, ha_index: {}, last_attempt_id: null };
ledger.ha_index ??= {};
// A call whose receipt never arrived (restart during the call) stops
// accepting Home Assistant evidence once a newer attempt opens.
for (const attempt of Object.values(ledger.attempts)) {
    if (attempt.origin === "nodered" && attempt.receipt_ms == null && attempt.superseded_ms == null) {
        attempt.superseded_ms = now;
    }
}
ledger.attempts[attemptId] = {
    attempt_id: attemptId,
    origin: "nodered",
    command,
    opened_ms: now,
    opened_at: new Date(now).toISOString(),
    receipt_ms: null,
    superseded_ms: null,
    ha_attempt_key: null,
    binding: "attempt_id",
    result: "pending",
    sources: {},
    notice: { state: "none", at: null, trigger_source: null },
    updated_ms: now
};
const kept = Object.values(ledger.attempts)
    .sort((a, b) => (b.opened_ms ?? 0) - (a.opened_ms ?? 0)).slice(0, KEEP_MAX);
ledger.attempts = Object.fromEntries(kept.map((attempt) => [attempt.attempt_id, attempt]));
ledger.ha_index = Object.fromEntries(Object.entries(ledger.ha_index)
    .filter(([, id]) => Object.hasOwn(ledger.attempts, id)));
ledger.last_attempt_id = attemptId;
flow.set(KEY, ledger, STORE);

msg.payload = { ...msg.payload, attempt_id: attemptId };
// The remote-command monitor owns these call errors: it notifies once per
// attempt, so the global observer records them without a second alert.
msg._observer_owned = ["vehicle_primary_remote_request_call_v1", "vehicle_primary_remote_request_unlock_call_v1"];
node.status({ fill: "blue", shape: "dot", text: `tentativa ${attemptId}: ${command}` });
return msg;
