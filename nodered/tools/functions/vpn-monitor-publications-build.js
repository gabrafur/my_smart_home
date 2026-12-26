const { role, current, report, internet, store, suffix, test_mode: testMode } = msg.vpn;
if (!role) return null;
current.last_checked_at = report.checked_at ?? null;
const online = current.phase === "online" || current.phase === "recovering";
const attributes = {
    state: current.phase, reason: current.reason,
    internet_state: internet.phase ?? "unknown",
    last_checked_at: current.last_checked_at,
    last_outage: current.last_outage_at ?? null,
    last_recovery: current.last_recovery_at ?? null
};
const publications = [
    [`nodered/infrastructure/vpn/${role}/connection`, online ? "ON" : "OFF"],
    [`nodered/infrastructure/vpn/${role}/state`, current.phase],
    [`nodered/infrastructure/vpn/${role}/attributes`, JSON.stringify(attributes)]
].map(([topic, payload]) => ({
    _vpn_test: testMode, _vpn_side_effect: "mqtt",
    _vpn_payload_meta: { test_mode: testMode, observer_kind: "vpn_mqtt" }, topic, payload
}));
// One line for every VPN, so the status does not flap between them. TESTE must not reach the observer.
if (!testMode) {
    const phases = Object.values(flow.get(`vpn_monitor_state_v1${suffix}`, store) ?? {});
    const all = (phase) => phases.every((item) => item.phase === phase);
    node.status({
        fill: all("online") ? "green" : phases.some((item) => item.phase === "offline") ? "red" : "yellow",
        shape: all("online") ? "dot" : "ring",
        text: phases.map((item) => `${item.label ?? "VPN"}: ${item.phase}`).join(" · ")
    });
}
return [publications];
