if (!String(msg.topic || "").startsWith("zigbee2mqtt/") || !String(msg.topic).endsWith("/availability")) {
    msg.zigbee_component_valid = false;
    return msg;
}
let value = msg.payload;
if (Buffer.isBuffer(value)) value = value.toString("utf8");
if (typeof value === "string") {
    try { const parsed = JSON.parse(value); value = parsed?.state ?? parsed; } catch { /* texto simples */ }
}
if (value && typeof value === "object") value = value.state;
const availability = String(value || "").toLowerCase();
const component = String(msg.topic).slice("zigbee2mqtt/".length, -"/availability".length);
msg.zigbee_component_valid = Boolean(component) && (availability === "online" || availability === "offline");
if (!msg.zigbee_component_valid) return msg;
msg.zigbee_component = component;
msg.zigbee_component_key = componentKey(component);
msg.zigbee_component_availability = availability;
msg.zigbee_now = Number(msg.monitor_now ?? Date.now());
msg.zigbee_now_iso = new Date(msg.zigbee_now).toISOString();
return msg;
