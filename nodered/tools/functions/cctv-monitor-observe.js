// Track only what the tick cannot read from the Home Assistant cache: whether
// the HA connection explicitly dropped, and the live (non-retained) internet
// state that proves the local network path. Readings come from the cache on
// every tick, so nothing here can leave the monitor blind after a reconnect.
const KEY = "cctv_monitor_observations";
const memo = flow.get(KEY, "memoryOnly") ?? { ha_link: "unknown" };
const now = Date.now();
if (msg.status) {
    const text = String(msg.status.text ?? "").toLowerCase();
    if (/^(?:home-assistant\.status\.(?:disconnected|error)|disconnected|not connected|connection (?:lost|error|failed|timed out))(?:$|: )/.test(text)) {
        memo.ha_link = "lost";
        flow.set("cctv_monitor_ready", {}, "memoryOnly"); // the count restarts even if it returns before the tick
    } else if (/^(?:home-assistant\.status\.)?(?:connected|running)$/.test(text)) {
        memo.ha_link = "up";
    } else return null;
} else if (msg.topic === "nodered/infrastructure/internet/state") {
    if (msg.retain === true) return null;
    // An expired sample already broke the confirmation, even if no tick saw it.
    const fresh = Number(flow.get("cctv_monitor_policy_v1", "persistent")?.uplink_fresh_s) * 1000;
    const kept = now - memo.uplink?.received_at <= fresh;
    memo.uplink = { state: String(msg.payload), received_at: now };
    if (memo.uplink.state !== "online" || !kept) flow.set("cctv_monitor_ready",
        { ...flow.get("cctv_monitor_ready", "memoryOnly"), both: null }, "memoryOnly");
} else if (/^binary_sensor\.cftv_(?:nvr|0[1-9]|1[0-5])_online$/.test(String(msg.data?.entity_id ?? ""))) {
    memo.ha_link = "up";
} else return null;
memo.ha_link_changed_at = now;
flow.set(KEY, memo, "memoryOnly");
node.status({ fill: memo.ha_link === "lost" ? "grey" : "blue", shape: "dot",
    text: `CFTV: Home Assistant ${memo.ha_link === "lost" ? "sem conexão" : "conectado"} · Internet ${memo.uplink?.state ?? "sem leitura"}` });
return null;
