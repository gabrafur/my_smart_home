// One message per VPN, so each keeps its own incident. The backup joins once the host has reported it.
const testMode = msg._vpn_test === true || msg.payload?.test_mode === true;
const suffix = testMode ? "__test" : "";
const store = testMode ? undefined : "persistent";
const get = (key) => store ? flow.get(`${key}${suffix}`, store) : flow.get(`${key}${suffix}`);
const now = Number(msg.vpn_now ?? Date.now());
const report = get("vpn_monitor_report_v1") ?? { checked_at: null, received_at: 0, vpns: [] };
const internet = get("vpn_monitor_internet_v1") ?? { phase: "unknown" };
const states = get("vpn_monitor_state_v1") ?? {};
const checkedAt = Date.parse(report.checked_at ?? "");
const reportFresh = Number.isFinite(checkedAt) && now - checkedAt <= msg.policy.report_stale_s * 1000;
const find = (role) => (report.vpns ?? []).find((item) => item.role === role);
const roles = [["vpn_primary", "tailscale", "Tailscale"], ["vpn_backup", "zerotier", "ZeroTier"]]
    .filter(([role]) => role === "vpn_primary" || find(role) || states[role]);
return [roles.map(([role, kind, label]) => {
    const previous = states[role] ?? {
        phase: "checking", incident_open: false, failure_started_at: null,
        recovery_started_at: null, last_notification_at: null
    };
    const sample = find(role);
    return {
        ...msg,
        vpn: {
            role, rev: previous.rev ?? 0, test_mode: testMode, suffix, store, now, report, internet,
            current: { ...previous, kind, label },
            internet_online: internet.phase === "online",
            healthy: reportFresh && sample?.healthy === true,
            failure_reason: !reportFresh ? "telemetry_stale" : sample ? String(sample.reason ?? "not_online") : "vpn_not_detected"
        }
    };
})];
