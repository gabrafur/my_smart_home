// Classify each probe as online, offline or unknown. Only "on" and "off" read
// from a connected Home Assistant count. "off" also needs the local network
// confirmed (a fresh live internet state); otherwise it is unknown. Unknown
// never confirms either side. Time counts only while Home Assistant (and, for
// "off", the local network) stays confirmed: a drop starts the count again. probe = "missing" when there is no on/off.
const test = msg.test_mode === true;
const policy = flow.get("cctv_monitor_policy_v1", "persistent");
msg.policy_available = Boolean(policy?.channels);
if (!msg.policy_available) return msg;
const memo = flow.get(test ? "cctv_monitor_test_observations" : "cctv_monitor_observations", "memoryOnly") ?? {};
const now = test && Number.isFinite(msg.cctv_now) ? msg.cctv_now : Date.now();
const entities = {};
if (test) Object.assign(entities, memo.entities);
else for (const entity of Array.isArray(msg.cctv_entities) ? msg.cctv_entities : []) {
    const match = /^binary_sensor\.cftv_(nvr|0[1-9]|1[0-5])_online$/.exec(String(entity?.entity_id));
    if (match) entities[match[1]] = { state: String(entity.state), since: Date.parse(entity.last_changed) };
}
const linkUp = memo.ha_link === "up";
const uplinkAge = now - Number(memo.uplink?.received_at);
const uplink = memo.uplink?.state === "online" && uplinkAge >= 0 && uplinkAge <= policy.uplink_fresh_s * 1000;
const readyKey = test ? "cctv_monitor_test_ready" : "cctv_monitor_ready";
const ready = flow.get(readyKey, "memoryOnly") ?? {};
const keep = (at, ok) => !ok ? null : Number.isFinite(at) && at <= now ? at : now;
ready.ha = keep(ready.ha, linkUp);
ready.both = keep(ready.both, linkUp && uplink);
flow.set(readyKey, ready, "memoryOnly");
const read = (key) => {
    const entry = linkUp ? entities[key] : null;
    const raw = entry?.state === "on" ? "online" : entry?.state === "off" ? "offline" : "unknown";
    const state = raw === "offline" && !uplink ? "unknown" : raw;
    const probe = raw === "unknown" ? "missing" : "present";
    if (state === "unknown") return { state, probe, since: null, elapsed_s: null };
    const since = Math.min(Number.isFinite(Number(entry.since)) ? Number(entry.since) : now, now);
    return { state, probe, since, elapsed_s: Math.floor((now - Math.max(since, state === "offline" ? ready.both : ready.ha)) / 1000) };
};
msg.cctv = {
    test, now, policy, ha_link: memo.ha_link ?? "unknown", uplink: uplink ? "online" : "unconfirmed",
    nvr: read("nvr"),
    channels: Object.fromEntries(Object.keys(policy.channels).map((id) => [id, read(id)]))
};
return msg;
