const TEST_MODE =
    msg._vehicle_primary_remote_command_test === true ||
    msg.payload?.test_mode === true;
const STORE = TEST_MODE ? undefined : "persistent";
const KEY = TEST_MODE
    ? "vehicle_primary_remote_command_monitor_v1__test"
    : "vehicle_primary_remote_command_monitor_v1";

if (msg.payload?.event === "reset") {
    flow.set(KEY, null, STORE);
    node.status({
        fill: "blue",
        shape: "dot",
        text: "TESTE do comando remoto resetado"
    });
    return null;
}

const entity = msg.payload?.entity ?? msg.payload ?? {};
const state = String(entity.state ?? "unknown").toLowerCase();
const attributes = entity.attributes ?? {};
if (state !== "failed") return null;

const preconditions = msg.payload?.preconditions ?? {};
const stateOf = (value) => String(value?.state ?? "unknown").toLowerCase();

const command = String(attributes.command ?? "unknown")
    .replace(/[^a-zA-Z0-9_-]/g, "") || "unknown";
const failureStage = String(attributes.failure_stage ?? "unknown")
    .replace(/[^a-zA-Z0-9_-]/g, "") || "unknown";
const observedAt = String(
    attributes.failed_at ??
    attributes.updated_at ??
    entity.last_updated ??
    "unknown"
).slice(0, 64);
const incidentKey = [command, failureStage, observedAt].join("|");
const previous = flow.get(KEY, STORE) ?? {};
if (previous.incident_key === incidentKey) return null;

const reason = String(attributes.reason ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 280);
const doorSensors = ["front_left_door", "front_right_door", "back_left_door", "back_right_door", "trunk"];
const blockers = [];
if (["lock", "climate_on"].includes(command)) {
    blockers.push(...doorSensors.filter((key) => stateOf(preconditions[key]) === "on"));
    if (stateOf(preconditions.engine) === "on") blockers.push("engine");
}
if (command === "climate_on" && stateOf(preconditions.lock) === "unlocked") blockers.push("lock");

const telemetryAt = Date.parse(preconditions.telemetry?.state ?? "");
const telemetryAgeMinutes = Number.isFinite(telemetryAt)
    ? Math.max(0, Math.round((Date.now() - telemetryAt) / 60000))
    : null;

flow.set(KEY, {
    version: 1,
    incident_key: incidentKey,
    command,
    failure_stage: failureStage,
    observed_at: observedAt,
    notified_at: Date.now()
}, STORE);

msg._vehicle_primary_remote_command_test = TEST_MODE;
msg.payload = {
    event: "vehicle_remote_command_failed",
    test_mode: TEST_MODE,
    command,
    failure_stage: failureStage,
    observed_at: observedAt,
    side_effect: "notify:resident_primary+persistent_notification"
};
msg.vehicle_command_notice = { command, reason, failureStage, blockers, telemetryAgeMinutes };
msg.notification = { id: "vehicle_primary_remote_command_failed" };

node.status({
    fill: "red",
    shape: "ring",
    text: `falha confirmada: ${command}`
});
node.warn(
    "VEHICLE_PRIMARY_REMOTE_COMMAND_FAILED " +
    `command=${command} stage=${failureStage}`
);
return msg;
