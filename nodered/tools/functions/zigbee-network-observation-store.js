const test = msg._zigbee_test === true;
const key = "zigbee_bridge_observation" + (test ? "__test" : "");
const memory = test ? undefined : "memoryOnly";
const old = flow.get(key, memory) || {};
const fact = msg.zigbee_fact;
const now = fact.received_at;
if (now < old.received_at) return null;
const transport = fact.source === "mqtt.status";
if (!transport && old.connected == null) {
    old.connected = true;
    old.session = "rx-" + now;
    old.transport = { source: "mqtt_rx", session: old.session, at: now, received_at: now };
}
let next;
if (transport) {
    const up = fact.state === "connected";
    if (old.connected === up) return null;
    fact.session = up ? String(now) + "-" + (msg._msgid || "mqtt") : old.session || "startup";
    next = { tick_at: old.tick_at, state: "unknown", changed_at: now, session: fact.session, connected: up,
        transport: fact, lost_at: old.lost_at ?? now, watermark: old.watermark };
} else {
    const policy = flow.get("zigbee_monitor_policy_v2", "persistent");
    const limit = Number(policy?.failure_confirmation_s) * 1000;
    if (old.connected !== true || !(now - fact.at <= limit) || fact.at < old.transport.at ||
        fact.at <= old.watermark || fact.at < old.lost_at) return null;
    fact.session = old.session;
    const stored = flow.get("zigbee_network_monitor_state_v1" + (test ? "__test" : ""), test ? undefined : "persistent");
    if (stored?.incident_open && fact.at <= stored.bridge_down?.at) return null;
    next = { ...old, state: fact.state, watermark: fact.at, direct: fact,
        changed_at: old.state === fact.state && !(old.direct?.expires && old.direct.expires <= now) ? old.changed_at : now,
        first_sample: old.first_sample ?? fact, lost_at: null };
}
next.received_at = now;
// Invalidate before the next monitor tick, even if a delayed effect arrives later.
if (!test) global.set("zigbee_bridge_coverage_v1", undefined, "memoryOnly");
flow.set(key, next, memory);
return msg;
