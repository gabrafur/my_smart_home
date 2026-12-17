const TEST_MODE =
    msg._vehicle_primary_remote_command_test === true ||
    msg.payload?.test_mode === true;
const STORE = TEST_MODE ? undefined : "persistent";
const KEY = TEST_MODE
    ? "vehicle_primary_remote_command_monitor_v1__test"
    : "vehicle_primary_remote_command_monitor_v1";
const LEDGER_KEY = TEST_MODE
    ? "vehicle_primary_remote_attempts_v1__test"
    : "vehicle_primary_remote_attempts_v1";

if (msg.payload?.event === "reset") {
    flow.set(KEY, null, STORE);
    flow.set(LEDGER_KEY, null, STORE);
    node.status({
        fill: "blue",
        shape: "dot",
        text: "TESTE do comando remoto resetado"
    });
    return null;
}

const now = Date.now();
const payload = msg.payload ?? {};
const nodeRedReceipt = payload.source === "nodered" || (payload.request_dispatched === true && !payload.entity);
const entity = nodeRedReceipt && payload.request_dispatched === true && !payload.entity
    ? { state: "accepted", attributes: { command: payload.command } }
    : payload.entity ?? payload;
const state = String(entity.state ?? "unknown").toLowerCase();
const attributes = entity.attributes ?? {};
const command = String(attributes.command ?? payload.command ?? "unknown")
    .replace(/[^a-zA-Z0-9_-]/g, "") || "unknown";
const climate = command === "climate_on" || command === "climate_off";
const acceptedAt = Date.parse(attributes.accepted_at ?? "");
const confirmed = !nodeRedReceipt && climate && state === "accepted" &&
    attributes.result_stage === "confirmed" && Number.isFinite(acceptedAt);

msg._vehicle_primary_remote_command_test = TEST_MODE;
if (confirmed) {
    // Climate confirmations are Home Assistant-only notices, deduplicated per command.
    const previous = flow.get(KEY, STORE) ?? {};
    const confirmations = previous.confirmed_at ?? {};
    if (acceptedAt <= (confirmations[command] ?? -Infinity)) return null;
    flow.set(KEY, { ...previous, version: 1, confirmed_at: { ...confirmations, [command]: acceptedAt } }, STORE);
    msg.payload = {
        event: "vehicle_remote_command_confirmed",
        test_mode: TEST_MODE,
        command,
        observed_at: attributes.accepted_at,
        side_effect: "notify:resident_primary+resident_secondary"
    };
    msg.vehicle_command_notice = { command, climate, confirmed: true };
    msg.notification = {};
    node.status({ fill: "green", shape: "dot", text: `Bluelink confirmou: ${command}` });
    return [msg, null];
}

// Evidence that does not end an attempt only helps bind the HA attempt.
const finalState = state === "failed" || (nodeRedReceipt && state === "accepted");
if (!finalState && !(state === "requesting" && !nodeRedReceipt)) return null;

// Normalised evidence for the attempt ledger (next node).
const token = (value, size) => String(value ?? "").replace(/[^a-zA-Z0-9_:.+-]/g, "").slice(0, size);
const observedAt = String(
    attributes.failed_at ??
    attributes.accepted_at ??
    attributes.updated_at ??
    entity.last_updated ??
    new Date(now).toISOString()
).slice(0, 64);
// Notice context, used only if this evidence ends up notifying.
const preconditions = payload.preconditions ?? {};
const stateOf = (value) => String(value?.state ?? "unknown").toLowerCase();
const doorSensors = ["front_left_door", "front_right_door", "back_left_door", "back_right_door", "trunk"];
const blockers = [];
if (["lock", "climate_on"].includes(command)) {
    blockers.push(...doorSensors.filter((key) => stateOf(preconditions[key]) === "on"));
    if (stateOf(preconditions.engine) === "on") blockers.push("engine");
}
if (command === "climate_on" && stateOf(preconditions.lock) === "unlocked") blockers.push("lock");

const telemetryAt = Date.parse(preconditions.telemetry?.state ?? "");
const telemetryAgeMinutes = Number.isFinite(telemetryAt)
    ? Math.max(0, Math.round((now - telemetryAt) / 60000))
    : null;

msg.vehicle_remote_evidence = {
    source: nodeRedReceipt ? "nodered" : "home_assistant",
    state,
    command,
    climate,
    final: finalState,
    failure_stage: token(attributes.failure_stage ?? (state === "accepted" ? "accepted" : "unknown"), 40) || "unknown",
    observed_at: observedAt,
    reason: String(attributes.reason ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 280),
    attempt_id: token(payload.attempt_id, 64),
    requested_at: token(attributes.requested_at, 64),
    updated_at: token(attributes.updated_at ?? entity.last_updated, 64) || token(observedAt, 64),
    blockers,
    telemetry_age_minutes: telemetryAgeMinutes
};
return [null, msg];
