const test = msg._zigbee_test === true;
const key = "zigbee_bridge_observation" + (test ? "__test" : "");
const mem = test ? undefined : "memoryOnly";
const old = flow.get(key, mem) || {};
const fact = msg.zigbee_fact, { at, state, received_at: now } = fact;
const cover = "zigbee_bridge_coverage_v1";
const put = (k, v) => test || global.set(k, v, mem);
if (now < old.received_at) return null;
const transport = fact.source === "mqtt.status";
if (!transport && old.connected == null) {
  old.connected = true;
  old.session = "rx-" + now;
  old.transport = { source: "mqtt_rx", session: old.session, at: now, received_at: now };
}
let next;
if (transport) {
  const up = state === "connected";
  if (old.connected === up) return null;
  fact.session = up ? now + "-" + (msg._msgid || "mqtt") : old.session || "startup";
  next = { tick_at: old.tick_at, state: "unknown", changed_at: now, session: fact.session, connected: up,
    transport: fact, lost_at: old.lost_at ?? now, watermark: old.watermark };
} else {
  if (old.connected !== true || at < old.transport.at || at <= old.watermark || at < old.lost_at ||
    !(now - at <= flow.get("zigbee_monitor_policy_v2", "persistent")?.failure_confirmation_s * 1000)) return null;
  fact.session = old.session;
  const s = flow.get("zigbee_network_monitor_state_v1" + (test ? "__test" : ""), test ? undefined : "persistent");
  if (s?.incident_open && at <= s.bridge_down?.at) return null;
  next = { ...old, state, watermark: at, direct: fact, first_sample: old.first_sample ?? fact, lost_at: null };
  if (old.state !== state || (old.direct?.expires || Infinity) <= now) {
    next.changed_at = now;
    if (state === "offline") put("zigbee_bridge_outage_v1", "" + Math.random());
  }
}
next.received_at = now;
if (!test) flow.set(cover, state === "offline" ? global.get(cover, mem) ?? flow.get(cover, mem) : undefined, mem);
put(cover);
flow.set(key, next, mem);
return msg;
