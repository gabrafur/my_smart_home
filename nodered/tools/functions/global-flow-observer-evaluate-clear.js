const data = msg._observer_evaluation;
const getState = () => data.store ? flow.get(data.state_key, data.store) : flow.get(data.state_key);
const state = getState();
if (state?.version !== 2) return null;
if (data.kind === "icloud_refresh") {
    if (data.store !== "persistent" || data.state_key !== "global_flow_observer_v1" ||
        !["primary", "secondary"].includes(data.role) || msg._global_observer_test || msg.payload?.test_mode) return null;
    const source = "people_visual_" + data.role + "_icloud_update";
    const tab = "ea0a6aa0d24ff863";
    const fix = global.get("icloud_location_recovery_v1", "memoryOnly")?.[data.role];
    const now = Date.now();
    if (!Number.isFinite(fix?.at) || !Number.isFinite(fix.until) || fix.at > now || now >= fix.until) return null;
    // Re-read all error signatures. A newer failure at the same node vetoes dismissal.
    const matches = Object.entries(state.errors ?? {}).filter(([, e]) =>
        e.flow_id === tab && e.source_id === source);
    if (!matches.length || !matches.every(([, e]) => {
        // A panel-only maintenance alert deliberately has no mobile dedupe stamp.
        const published = e.notified_at ?? e.maintenance_deferred_at;
        return Number.isFinite(published) && Number.isFinite(e.last_seen_at) &&
            Math.max(e.last_seen_at, published, e.maintenance_deferred_at ?? 0) < fix.at;
    })) return null;
    for (const [key] of matches) delete state.errors[key];
    flow.set(data.state_key, state, data.store);
    return {
        payload: { observer_kind: "node_recovery", persistent_incident_kind: "node_error",
            persistent_notification_operation: "dismiss", mobile_notification: false,
            flow_id: tab, source_id: source, resolution: "recovered" },
        alert: { title: "iCloud: localização atualizada", message: "O iCloud voltou a fornecer uma posição recente.",
            severity: "resolved", translations: { en: {
                title: "iCloud: location updated", message: "iCloud reported a fresh position."
            } } }
    };
}
state.status_incidents ??= {};
const previous = state.status_incidents[data.key];
delete state.status_incidents[data.key];
if (data.store) flow.set(data.state_key, state, data.store);
else flow.set(data.state_key, state);
if (!Number.isFinite(previous?.notified_at)) return null;

msg.payload = {
    test_mode: data.test_mode,
    observer_kind: "node_recovery",
    persistent_incident_kind: "node_unavailable",
    persistent_notification_operation: "dismiss",
    mobile_notification: false,
    incident_key: data.key,
    resolution: data.active ? "corroboration_lost" : "recovered"
};
msg.alert = {
    title: data.test_mode
        ? "TESTE — Incidente do Node-RED encerrado"
        : "Incidente do Node-RED encerrado",
    message: "A condição de indisponibilidade não está mais ativa."
};
return msg;
