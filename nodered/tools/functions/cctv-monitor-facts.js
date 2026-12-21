// Classify each probe as online, offline or unknown. Only "on" and "off" read
// from a connected Home Assistant count; missing, unavailable or any other
// value is unknown and never confirms either side.
const test = msg.test_mode === true;
const policy = flow.get("cctv_monitor_policy_v1", "persistent");
msg.policy_available = Boolean(policy?.channels);
if (!msg.policy_available) return msg;
const memo = flow.get(test ? "cctv_monitor_test_observations" : "cctv_monitor_observations", "memoryOnly") ?? {};
const now = test && Number.isFinite(msg.cctv_now) ? msg.cctv_now : Date.now();
const linkUp = memo.ha_link === "up";
const read = (key) => {
    const entry = linkUp ? memo.entities?.[key] : null;
    const state = entry?.state === "on" ? "online" : entry?.state === "off" ? "offline" : "unknown";
    if (state === "unknown") return { state, since: null, elapsed_s: null };
    const since = Math.min(Number(entry.since) || now, now);
    return { state, since, elapsed_s: Math.floor((now - since) / 1000) };
};
msg.cctv = {
    test, now, policy,
    ha_link: memo.ha_link ?? "unknown",
    nvr: read("nvr"),
    channels: Object.fromEntries(Object.keys(policy.channels).map((id) => [id, read(id)]))
};
return msg;
