// Validate the visible CCTV policy. A rejected value keeps the last valid one.
const KEY = "cctv_monitor_policy_v1";
const LIMITS = {
    nvr_offline_confirm_s: [60, 1800],
    channel_offline_confirm_s: [60, 3600],
    recovery_confirm_s: [30, 900],
    probe_missing_alert_s: [1800, 172800],
    uplink_fresh_s: [60, 900]
};
const input = msg.payload ?? {};
const problems = [];
const policy = { version: 1 };
for (const [name, [min, max]] of Object.entries(LIMITS)) {
    const value = input[name];
    if (!Number.isInteger(value) || value < min || value > max) problems.push(name);
    else policy[name] = value;
}
const channels = {};
const entries = input.channels && typeof input.channels === "object" && !Array.isArray(input.channels)
    ? Object.entries(input.channels) : [];
if (entries.length < 1 || entries.length > 15) problems.push("channels");
for (const [id, label] of entries) {
    if (!/^(0[1-9]|1[0-5])$/.test(id) || typeof label !== "string" || !label.trim() || label.length > 40) {
        problems.push("channel " + id);
    } else channels[id] = label.trim();
}
if (problems.length) {
    node.status({ fill: "yellow", shape: "ring", text: "CFTV: política recusada · " + problems.join(", ") });
    return null;
}
policy.channels = channels;
flow.set(KEY, policy, "persistent");
node.status({ fill: "green", shape: "dot", text: `CFTV: política válida · ${entries.length} canais` });
return null;
