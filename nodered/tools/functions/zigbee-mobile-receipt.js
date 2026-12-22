// Only a successful response from the primary mobile link can acknowledge a bridge outage.
const d = msg.notification_delivery;
const s = msg.zigbee_state;
if (msg._zigbee_test || msg.test_mode || msg.notification?.test_mode ||
    d?.status !== "accepted" || d.simulated || d.channel !== "mobile" ||
    d.source !== "monitoramento_zigbee" || d.recipient !== "resident_primary" ||
    msg.notification?.id !== "zigbee_network_failure" || !s?.bridge_down ||
    !["network_down", "network_reminder"].includes(msg.zigbee_event)) return null;
const live = flow.get("zigbee_network_monitor_state_v1", "persistent");
const issued = Date.parse(s.last_notification_at);
if (live?.incident_open && live.incident_id === s.incident_id &&
    live.bridge_down?.since === s.bridge_down.since && issued === Date.parse(live.last_notification_at) &&
    Number.isFinite(d.accepted_at) && d.accepted_at >= issued) {
    const bridge = global.get("zigbee_bridge_coverage_v1", "memoryOnly");
    const binding = global.get("publicBindings")?.roles?.zigbee_bridge?.smlight_entry_id;
    if (!bridge?.entry || binding !== bridge.entry || d.accepted_at >= bridge.expires ||
        live.raw_state !== "offline" || bridge.issued !== issued || bridge.id !== s.incident_id ||
        bridge.since !== s.bridge_down.since) return null;
    global.set("zigbee_mobile_receipt_v1", {
        entry: bridge.entry,
        id: s.incident_id, issued, since: s.bridge_down.since, accepted: d.accepted_at
    }, "memoryOnly");
}
return null;
