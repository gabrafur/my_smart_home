// TESTE only: cumulative synthetic readings in separate memory, then the real
// evaluation. Each step also stands in for the internet monitor's live state
// (online unless a step says otherwise). Never touches production readings,
// incidents or delivery.
const OBS = "cctv_monitor_test_observations";
const now = Number(msg.cctv_now);
const event = msg.cctv_test_event;
if (event === "reset") {
    flow.set(OBS, { ha_link: "up", uplink_sim: "online", entities: {} }, "memoryOnly");
    flow.set("cctv_monitor_test_ready", {}, "memoryOnly");
    flow.set("cctv_monitor_test_incidents_v1", { nvr: null, channels: null }, "memoryOnly");
    node.status({ fill: "blue", shape: "dot", text: "TESTE CFTV: estado sintético zerado" });
    return null;
}
let memo = flow.get(OBS, "memoryOnly") ?? { ha_link: "up", uplink_sim: "online", entities: {} };
if (event === "restart") memo = { ha_link: "unknown", uplink_sim: memo.uplink_sim, entities: {} };
if (event === "ha_lost") memo = { ha_link: "lost", uplink_sim: memo.uplink_sim, entities: {} };
if (event === "uplink") memo.uplink_sim = String(msg.cctv_test_state);
if (event === "state") {
    const channels = Object.keys(flow.get("cctv_monitor_policy_v1", "persistent")?.channels ?? {});
    const targets = msg.cctv_test_target === "all" ? ["nvr", ...channels] : [String(msg.cctv_test_target)];
    memo.ha_link = "up";
    for (const target of targets) memo.entities[target] = { state: String(msg.cctv_test_state), since: now };
}
memo.uplink = { state: memo.uplink_sim ?? "online", received_at: now };
flow.set(OBS, memo, "memoryOnly");
node.status({ fill: "blue", shape: "dot", text: `TESTE CFTV: ${event} ${msg.cctv_test_target ?? ""}`.trim() });
return { test_mode: true, cctv_now: now, topic: "cctv_test" };
