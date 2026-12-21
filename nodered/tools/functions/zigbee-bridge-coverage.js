// Publish only the current bridge evidence, never device names or notification text.
if (msg._zigbee_test === true) return null;
const s = msg.zigbee_state;
const active = s.incident_open && s.phase === "offline" && s.raw_state === "offline" && s.bridge_down;
global.set("zigbee_bridge_coverage_v1", active ? {
    id: s.incident_id, since: s.bridge_down.since, checked: msg.zigbee_now,
    expires: msg.zigbee_now + msg.policy.failure_confirmation_s * 1000,
    issued: Date.parse(s.last_notification_at), reminder: Date.parse(s.next_reminder_at)
} : undefined, "memoryOnly");
return null;
