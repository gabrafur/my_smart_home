const now = Number(msg.monitor_now ?? Date.now());
const manual = msg._zigbee_test === true && !msg.topic;
if (manual && !msg.status && !flow.get("zigbee_bridge_observation__test")) {
    flow.set("zigbee_bridge_observation__test", { connected: true, session: "manual", transport: { at: now, source: "manual", session: "manual" } });
}
let value = msg.payload;
let source = msg.topic;
let at = now;
let state, expires, stamp;
if (msg.status) {
    source = "mqtt.status";
    const text = String(msg.status.text || "").toLowerCase();
    if (/disconnect|offline|error|connecting|unavailable|failed/.test(text)) state = "disconnected";
    else if (/connected$/.test(text) && msg.status.fill === "green") state = "connected";
    else return null;
} else {
    if (Buffer.isBuffer(value)) value = value.toString("utf8");
    if (typeof value === "string") {
        try { value = JSON.parse(value); } catch { /* Plain MQTT state. */ }
    }
    state = value?.state ?? value;
    // Any "online" ends the outage for SMLIGHT, even if dropped below.
    if (state === "online" && !msg._zigbee_test) global.set("zigbee_bridge_outage_v1", "-", "memoryOnly");
    if (!manual && (source !== "zigbee2mqtt/bridge/state" || msg.retain !== false || msg.dup)) return null;
    if (manual) source = "manual";
    if (state !== "online" && state !== "offline") return null;
    stamp = value?.timestamp ?? value?.observed_at;
    const parse = v => typeof v === "number" ? v : Date.parse(v);
    if (stamp != null) at = parse(stamp);
    const until = value?.expires_at ?? value?.fresh_until;
    expires = parse(until);
    if (until != null && !(expires > now)) return null;
    if (msg.properties?.messageExpiryInterval === 0 || !Number.isFinite(at) || at > now) return null;
}
msg.zigbee_observation_valid = true;
msg.zigbee_fact = { source, state, at, expires: Number.isFinite(expires) ? expires : null, received_at: now, clock: stamp != null ? "source" : "mqtt_rx" };
msg.zigbee_now = now;
return msg;
