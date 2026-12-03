// Node-RED decides whether heavy maintenance is context; the host only reports stage facts.
const test = msg._global_observer_test === true;
const key = test ? "maintenance_window_v1__test" : "maintenance_window_v1";
const store = test ? undefined : "persistent";
const policy = flow.get("maintenance_window_policy_v1", "persistent");
const facts = msg.maintenance_facts;
const now = Number(msg.observer_now ?? Date.now());
const settleMs = Number(policy?.maintenance_settle_minutes) * 60000;
const maxMs = Number(policy?.maintenance_max_minutes) * 60000;
const previous = store ? flow.get(key, store) : flow.get(key);
let next;
if (policy?.complete !== true || !Number.isFinite(settleMs) || !Number.isFinite(maxMs)) {
    next = { active: false, reason: "policy_pending" };
} else if (facts?.version !== 1 || facts.readable !== true || !Array.isArray(facts.stages)) {
    next = { active: false, reason: "facts_unknown" };
} else {
    const busy = facts.stages.filter((s) => s.state === "running" || s.state === "requested").map((s) => s.stage);
    const finished = Math.max(-Infinity, ...facts.stages.map((s) => s.finished_at).filter(Number.isFinite));
    const settling = busy.length === 0 && now >= finished && now - finished <= settleMs;
    if (busy.length === 0 && !settling) {
        next = { active: false, reason: "idle" };
    } else {
        const continuing = previous?.active === true || previous?.reason === "max_duration_exceeded";
        const started = facts.stages.map((s) => s.started_at)
            .filter((at) => Number.isFinite(at) && at <= now && now - at <= maxMs);
        const openedAt = continuing && Number.isFinite(previous.opened_at) ? previous.opened_at : Math.min(now, ...started);
        // A stuck marker must not mute the observer forever: past the cap, alerts flow again.
        next = now - openedAt > maxMs
            ? { active: false, reason: "max_duration_exceeded", opened_at: openedAt }
            : { active: true, reason: busy.length > 0 ? "heavy_stage_busy" : "settling", opened_at: openedAt,
                stages: busy, settle_until: settling ? finished + settleMs : null };
    }
}
msg.maintenance_window = { version: 1, ...next, observed_at: now, test_mode: test };
if (store) flow.set(key, msg.maintenance_window, store);
else flow.set(key, msg.maintenance_window);
node.status(next.active
    ? { fill: test ? "blue" : "yellow", shape: "dot", text: (test ? "TESTE " : "") + "manutenção ativa: " + (next.stages.join(", ") || "carência") }
    : { fill: test ? "blue" : "grey", shape: "ring", text: (test ? "TESTE " : "") + "sem manutenção: " + next.reason });
return msg;
