// Offline is already owned by monitoramento_zigbee. Missing data with
// a responding radio is a different incident. Unknown never means recovery.
const {policy, test, now} = msg.cctv;
const key = test ? "access_test_v1" : "access_v1";
const store = test ? "memoryOnly" : "persistent";
const book = flow.get(key, store) ?? {};
const before = JSON.stringify(book);
const events = [];
// Open incidents survive restart. Unobserved intervals cannot confirm changes.
const last = flow.get(key + "_tick", "memoryOnly");
const gap = !Number.isFinite(last) || now < last || now - last > policy.max_gap_s * 1000;
flow.set(key + "_tick", now, "memoryOnly");
for (const role of Object.keys(policy.contacts)) {
    const r = msg.security[role];
    r.alerts = [];
    const checks = {
        prolonged: [r.position === "unknown" ? null : r.position === "not_closed", policy[role + "_s"]],
        missing: [r.radio === "online" && r.quality !== "stale" ? r.quality === "missing" : null, policy.missing_s],
        battery: [r.low, policy.battery_s]
    };
    for (const [reason, [bad, seconds]] of Object.entries(checks)) {
        const id = role + "_" + reason;
        const state = book[id] ?? {};
        if (gap || (reason === "prolonged" && Date.parse(r.changed) > state.since)) delete state.since;
        if (bad === null || bad === Boolean(state.open)) {
            delete state.since;
        } else {
            if (!Number.isFinite(state.since) || now < state.since) state.since = now;
            if (now - state.since >= 1000 * (bad ? seconds : policy.recovery_confirm_s)) {
                if (bad) state.open = state.since;
                events.push({role, reason, test, now, open: bad, since: state.open});
                if (!bad) delete state.open;
                delete state.since;
            }
        }
        if (state.open) r.alerts.push(reason);
        if (Object.keys(state).length) book[id] = state;
        else delete book[id];
    }
}
if (JSON.stringify(book) !== before) flow.set(key, book, store);
const rec = msg.security.recorder;
rec.alerts = [rec.incident && "nvr", rec.probe && "probe", rec.affected.length && "channels"].filter(Boolean);
const alerts = Object.values(msg.security).flatMap(r => r.alerts);
const unverified = Object.keys(policy.contacts).some(k => msg.security[k].quality !== "fresh");
msg.security.status = rec.incident ? "critical" : alerts.length ? "warning" :
    unverified || rec.ping !== "online" || Object.values(rec.channels).some(v => v !== "online") ? "incomplete" : "monitored";
return [{test_mode:test, payload:JSON.stringify(msg.security)}, events];
