// One record and one notice per remote-command attempt. The classifier hands
// over normalised evidence; Node-RED receipts carry the attempt_id minted
// before the call, and the HA side joins an attempt only by a proven lease.
const TEST_MODE = msg._vehicle_primary_remote_command_test === true;
const STORE = TEST_MODE ? undefined : "persistent";
const LEDGER_KEY = TEST_MODE
    ? "vehicle_primary_remote_attempts_v1__test"
    : "vehicle_primary_remote_attempts_v1";
// Upper bound of one blocking call whose receipt never arrived.
const LEASE_MAX_MS = 15 * 60 * 1000;
const KEEP_MAX = 40;

const evidence = msg.vehicle_remote_evidence ?? {};
delete msg.vehicle_remote_evidence;
const { state, command, climate, source, reason } = evidence;
const finalState = evidence.final === true;
const failureStage = evidence.failure_stage;
const observedAt = evidence.observed_at;
const requestedAt = evidence.requested_at ?? "";
const updatedAt = evidence.updated_at ?? "";
const now = Date.now();
const stamp = (value) => {
    const parsed = Date.parse(value ?? "");
    return Number.isFinite(parsed) ? parsed : null;
};
const hash = (value) => {
    let result = 0x811c9dc5;
    for (const character of String(value)) result = Math.imul(result ^ character.charCodeAt(0), 0x01000193) >>> 0;
    return result.toString(16).padStart(8, "0");
};

const stored = flow.get(LEDGER_KEY, STORE);
const ledger = stored?.version === 1 && stored.attempts && typeof stored.attempts === "object"
    ? stored : { version: 1, attempts: {}, ha_index: {}, last_attempt_id: null };
ledger.ha_index ??= {};
const blankAttempt = (attemptId, origin, openedMs) => ({
    attempt_id: attemptId,
    origin,
    command,
    opened_ms: openedMs,
    opened_at: new Date(openedMs).toISOString(),
    receipt_ms: null,
    superseded_ms: null,
    ha_attempt_key: null,
    binding: origin === "nodered" ? "attempt_id" : "ha_only",
    result: "pending",
    sources: {},
    notice: { state: "none", at: null, trigger_source: null },
    updated_ms: now
});
const persist = () => {
    const kept = Object.values(ledger.attempts)
        .sort((a, b) => (b.opened_ms ?? 0) - (a.opened_ms ?? 0)).slice(0, KEEP_MAX);
    ledger.attempts = Object.fromEntries(kept.map((attempt) => [attempt.attempt_id, attempt]));
    ledger.ha_index = Object.fromEntries(Object.entries(ledger.ha_index)
        .filter(([, id]) => Object.hasOwn(ledger.attempts, id)));
    flow.set(LEDGER_KEY, ledger, STORE);
};

let attempt;
if (source === "nodered") {
    const attemptId = evidence.attempt_id ||
        `nr-${now.toString(36)}-${hash(`${command}|${failureStage}|${observedAt}`)}`;
    attempt = ledger.attempts[attemptId] ?? blankAttempt(attemptId, "nodered", now);
    ledger.attempts[attemptId] = attempt;
    // The same attempt's receipt redelivered (or replayed after restart).
    if (attempt.sources.nodered) return null;
    attempt.receipt_ms = now;
    attempt.sources.nodered = {
        result: state === "failed" ? "failed" : "accepted",
        stage: failureStage,
        at: observedAt,
        reason: state === "failed" ? reason : null
    };
} else {
    // HA attempt identity: the integration's requested_at when the alias
    // exposes it; otherwise the alias transition into "requesting", which the
    // integration publishes once at the start of every (serialized) call.
    const signature = `${command}|${state}|${failureStage}|${updatedAt}`;
    let haKey;
    if (stamp(requestedAt) !== null) haKey = `${command}|${requestedAt}`;
    else if (state === "requesting") haKey = `${command}|requesting|${updatedAt}`;
    else if (ledger.ha_index[signature]) haKey = null;
    else if (ledger.ha_open?.command === command) haKey = ledger.ha_open.key;
    else haKey = `${command}|unmarked|${signature}`;
    let attemptId = ledger.ha_index[signature] ?? (haKey ? ledger.ha_index[haKey] : undefined);
    const startMs = stamp(requestedAt) ?? (state === "requesting" ? stamp(updatedAt) : null);
    if (!attemptId && startMs !== null) {
        // Join a Node-RED attempt only when this is the single HA attempt that
        // started while that call was in flight for the same command.
        const candidates = Object.values(ledger.attempts).filter((item) =>
            item.origin === "nodered" && item.command === command && !item.ha_attempt_key &&
            item.opened_ms <= startMs &&
            startMs <= (item.receipt_ms ?? item.superseded_ms ?? item.opened_ms + LEASE_MAX_MS));
        if (candidates.length === 1) {
            attemptId = candidates[0].attempt_id;
            candidates[0].binding = "attempt_lease";
        }
    }
    attemptId ??= `ha-${hash(haKey ?? signature)}`;
    attempt = ledger.attempts[attemptId] ?? blankAttempt(attemptId, "home_assistant", startMs ?? now);
    ledger.attempts[attemptId] = attempt;
    if (haKey) {
        attempt.ha_attempt_key ??= haKey;
        ledger.ha_index[haKey] = attemptId;
    }
    ledger.ha_index[signature] = attemptId;
    if (state === "requesting") ledger.ha_open = { key: haKey, command };
    else if (ledger.ha_open && ledger.ha_open.key === attempt.ha_attempt_key) ledger.ha_open = null;
    const previous = attempt.sources.home_assistant;
    if (!finalState) {
        if (!previous) attempt.sources.home_assistant = { state, stage: null, at: null,
            started_at: requestedAt || updatedAt || null };
        attempt.updated_ms = now;
        persist();
        return null;
    }
    if (previous?.state === state) {
        persist();
        return null;
    }
    attempt.sources.home_assistant = { state, stage: failureStage, at: observedAt,
        started_at: previous?.started_at ?? (requestedAt || null), reason };
}

// A command result only ever states what the provider answered.
if (state === "failed") attempt.result = attempt.result === "accepted" ? "conflict" : "failed";
else if (attempt.result === "pending") attempt.result = "accepted";
else if (attempt.result === "failed") attempt.result = "conflict";
attempt.updated_ms = now;
ledger.last_attempt_id = attempt.attempt_id;

if (state !== "failed" || attempt.notice.state !== "none") {
    persist();
    node.status({ fill: state === "failed" ? "yellow" : "green", shape: "ring",
        text: `${attempt.attempt_id}: evidência ${source} anexada` });
    return null;
}

attempt.notice = { state: TEST_MODE ? "dry_run" : "sent_to_hub", at: new Date(now).toISOString(), trigger_source: source };
persist();

msg.payload = {
    event: "vehicle_remote_command_failed",
    test_mode: TEST_MODE,
    attempt_id: attempt.attempt_id,
    command,
    failure_stage: failureStage,
    observed_at: observedAt,
    evidence_source: source,
    side_effect: climate ? "notify:resident_primary+resident_secondary+persistent_notification"
        : "notify:resident_primary+persistent_notification"
};
msg.vehicle_command_notice = { command, climate, confirmed: false, reason, failureStage,
    blockers: evidence.blockers ?? [], telemetryAgeMinutes: evidence.telemetry_age_minutes ?? null };
msg.notification = { id: "vehicle_primary_remote_command_failed" };

node.status({ fill: "red", shape: "ring", text: `falha confirmada: ${command}` });
node.warn(
    "VEHICLE_PRIMARY_REMOTE_COMMAND_FAILED " +
    `attempt=${attempt.attempt_id} command=${command} stage=${failureStage} source=${source}`
);
return msg;
