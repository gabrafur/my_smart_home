// A nodes-only deploy can leave the broker connected without a new status event.
const topic = String(msg.topic || "");
if (msg.retain !== false || msg.dup || msg.properties?.messageExpiryInterval === 0 ||
    !/^zigbee2mqtt\/[^/]+$/.test(topic)) return null;
let p = msg.payload;
if (typeof p === "string") { try { p = JSON.parse(p); } catch { return null; } }
if (!Number.isFinite(p?.linkquality) || p.linkquality < 0 || p.linkquality > 255) return null;
const test = msg._zigbee_test === true;
const store = test ? undefined : "memoryOnly";
const suffix = test ? "__test" : "";
const key = "zigbee_bridge_observation" + suffix;
const o = flow.get(key, store) || {};
if (o.connected === false || o.first_sample) return null;
const now = Number(msg.monitor_now ?? Date.now());
const time = v => typeof v === "number" ? v : Date.parse(v);
const stamp = p.last_seen ?? p.timestamp;
const at = stamp == null ? now : time(stamp);
const limit = flow.get("zigbee_monitor_policy_v2", "persistent")?.failure_confirmation_s * 1000;
const since = o.received_at ?? flow.get("zigbee_boot_at" + suffix, store) ?? now;
const expires = p.expires_at ?? p.fresh_until;
if (!(at >= since && at <= now && now - at <= limit) ||
    (expires != null && !(time(expires) > now))) return null;
if (!o.connected) {
    o.connected = true;
    o.state = "unknown";
    o.session = "rx-" + now;
    o.transport = { source: "mqtt_rx", at: now, session: o.session, received_at: now };
}
o.received_at = now;
o.first_sample = { source: topic, session: o.session, at, received_at: now,
    clock: stamp == null ? "mqtt_rx" : "source" };
o.lost_at = null;
flow.set(key, o, store);
return null;
