// Heavy maintenance is context, not a verdict. Lifecycle alerts keep the HA notice
// and history now; the push waits for the window and is cancelled by recovery.
const payload = msg.payload ?? {};
if (msg._observer_delivery_test === true || msg._eva_private_delivery_test === true ||
    msg._maintenance_released === true) return msg;
const test = msg._global_observer_test === true || payload.test_mode === true;
const store = test ? undefined : "persistent";
const read = (key) => store ? flow.get(key, store) : flow.get(key);
const write = (key, value) => store ? flow.set(key, value, store) : flow.set(key, value);
const deferKey = test ? "maintenance_deferred_v1__test" : "maintenance_deferred_v1";
const kind = String(payload.observer_kind ?? "unknown");
const id = String(payload.persistent_incident_kind ?? kind) + ":" +
    String(payload.incident_key ?? ([payload.flow_id, payload.source_id].filter(Boolean).join("_") || "unknown"));
const deferred = read(deferKey) ?? { version: 1, entries: {} };
deferred.entries ??= {};
if (payload.persistent_notification_operation === "dismiss" || /(?:recovery|recovered)$/.test(kind)) {
    if (deferred.entries[id]) {
        delete deferred.entries[id];
        write(deferKey, deferred);
        msg.payload = { ...payload, maintenance_deferral_cancelled: true };
        node.status({ fill: "green", shape: "dot", text: "recuperado na manutenção: push cancelado" });
    }
    return msg;
}
const policy = flow.get("maintenance_window_policy_v1", "persistent");
const now = Number(msg.observer_now ?? Date.now());
if (kind === "node_error" && payload.push_timing === "morning" && payload.mobile_notification !== false &&
    (deferred.entries[id] || Object.keys(deferred.entries).length < 50)) {
    // Producer said the services are ready: the HA notice stays now, the phone waits for the morning.
    const start = Number(policy?.quiet_start_hour ?? 22), release = Number(policy?.morning_release_hour ?? 7);
    const hour = new Date(now).getHours();
    if ((test && payload.test_quiet_hours === true) || hour >= start || hour < release) {
        const at = new Date(now);
        at.setHours(release, 0, 0, 0);
        if (at.getTime() <= now) at.setDate(at.getDate() + 1);
        deferred.entries[id] = { deferred_at: now, release_at: at.getTime(), payload, alert: msg.alert };
        write(deferKey, deferred);
        msg.payload = { ...payload, mobile_notification: false, maintenance_deferred: true, maintenance_release: "morning" };
        node.status({ fill: "yellow", shape: "ring", text: "falha não urgente: push às " + release + "h" });
        return msg;
    }
}
const window = read(test ? "maintenance_window_v1__test" : "maintenance_window_v1");
const age = now - Number(window?.observed_at);
const active = window?.version === 1 && window.active === true &&
    age >= 0 && age <= Number(policy?.maintenance_facts_max_age_seconds) * 1000;
if (!active || payload.mobile_notification === false || payload.notification_audience === "eva_private") return msg;
const LIFECYCLE = new Set(["domain_alert", "action_required", "node_unavailable",
    "vpn_unavailable", "weekly_docs_worker_unavailable"]);
const TRANSIENT = new Set(["timeout", "interrupção", "indisponibilidade"]);
if (kind === "node_error") {
    // A producer's own diagnosis (e.g. a failed stage) is a real result: push now.
    if (!TRANSIENT.has(payload.failure_class) || payload.producer_diagnosis === true) return msg;
    const stateKey = test ? "global_flow_observer_v1__test" : "global_flow_observer_v1";
    const state = read(stateKey);
    const entry = state?.errors?.[payload.error_key];
    if (entry) {
        const repeated = Number.isFinite(entry.maintenance_deferred_at) && entry.maintenance_deferred_at >= Number(window.opened_at);
        // No dedupe stamp: the same error after the window pushes immediately.
        delete entry.notified_at;
        entry.maintenance_deferred_at = now;
        write(stateKey, state);
        if (repeated) return null;
    }
    msg.payload = { ...payload, mobile_notification: false, maintenance_deferred: true, maintenance_release: "on_recurrence" };
    node.status({ fill: "yellow", shape: "ring", text: "erro transitório na manutenção: só HA" });
    return msg;
}
if (!LIFECYCLE.has(kind) || (!deferred.entries[id] && Object.keys(deferred.entries).length >= 50)) return msg;
deferred.entries[id] = { deferred_at: now, payload, alert: msg.alert };
write(deferKey, deferred);
msg.payload = { ...payload, mobile_notification: false, maintenance_deferred: true, maintenance_release: "if_still_active" };
node.status({ fill: "yellow", shape: "ring", text: "push retido até o fim da manutenção" });
return msg;
