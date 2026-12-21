// Publish only the current bridge evidence, never device names or notification text.
if (msg._zigbee_test === true) return null;
const s = msg.zigbee_state;
const active = s.incident_open && s.phase === "offline" && s.raw_state === "offline" && s.bridge_down;
// Private deployment binding, verified against the adapter before configuration.
// Capture it at dispatch. A changed or missing binding cannot inherit an old acceptance.
const configured = typeof env !== "undefined" && env.get("ZIGBEE_BRIDGE_SMLIGHT_ENTRY_ID");
const previous = global.get("zigbee_bridge_coverage_v1", "memoryOnly");
const issued = Date.parse(s.last_notification_at);
const fresh = ["network_down", "network_reminder"].includes(msg.zigbee_event) && issued === msg.zigbee_now;
const continuous = previous?.id === s.incident_id && previous?.since === s.bridge_down?.since &&
    previous?.issued === issued && previous?.entry === configured;
const entry = typeof configured === "string" && /^(?:[a-f0-9]{32}|[0-9A-HJKMNP-TV-Z]{26})$/.test(configured) &&
    (fresh || continuous) ? configured : undefined;
global.set("zigbee_bridge_coverage_v1", active ? {
    entry,
    id: s.incident_id, since: s.bridge_down.since, checked: msg.zigbee_now,
    expires: msg.zigbee_now + msg.policy.failure_confirmation_s * 1000,
    issued, reminder: Date.parse(s.next_reminder_at)
} : undefined, "memoryOnly");
return null;
