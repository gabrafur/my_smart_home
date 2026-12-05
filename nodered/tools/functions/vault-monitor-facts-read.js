// One message per watched condition, plus one summary for the MQTT state.
const testMode = msg._vault_test === true || msg.payload?.test_mode === true;
const suffix = testMode ? "__test" : "";
const store = testMode ? undefined : "persistent";
const get = (key) => store ? flow.get(`${key}${suffix}`, store) : flow.get(`${key}${suffix}`);
const now = Number(msg.vault_now ?? Date.now());
const report = get("vault_monitor_report_v1") ?? null;
const states = get("vault_monitor_state_v1") ?? {};
const checkedAt = Date.parse(report?.checked_at ?? "");
const fresh = Number.isFinite(checkedAt) && now - checkedAt <= msg.policy.report_stale_s * 1000;
const confirm = msg.policy.failure_confirm_s;
const recover = msg.policy.recovery_confirm_s;
const conditions = [{ key: "report", failing: !fresh, reason: "telemetry_stale", confirm_s: confirm, recovery_s: recover, remind: true }];
if (fresh) {
    conditions.push({ key: "broker", failing: report.broker.unit !== "active", reason: report.broker.unit, confirm_s: confirm, recovery_s: recover, remind: true });
    conditions.push({ key: "tunnel", failing: report.tunnel.enabled && report.tunnel.unit !== "active", reason: report.tunnel.unit, confirm_s: confirm, recovery_s: recover, remind: true });
    const edge = report.edge ?? { unit: "unknown", enabled: false };
    conditions.push({ key: "edge", failing: edge.enabled && edge.unit !== "active", reason: edge.unit, confirm_s: confirm, recovery_s: recover, remind: true });
    if (report.rotations) {
        const failed = report.rotations.commit_failed_pending_preserved;
        conditions.push({ key: "rotation", failing: failed > 0, reason: String(failed), confirm_s: 0, recovery_s: 0, remind: true });
    }
    if (report.vault.reachable && report.vault.state !== "unknown") {
        const unlocked = report.vault.state === "unlocked";
        // The session is armed by the first unlock, so a vault that was never
        // unlocked since monitoring began does not raise a lock notice.
        const armed = states.session?.armed === true || unlocked;
        // A pause on request (Home Assistant, Eva) is its own reason, so its notice tells how to undo it.
        const reason = report.vault.locked_by ? `paused_${report.vault.locked_by}` : report.vault.state;
        conditions.push({ key: "session", failing: armed && !unlocked, reason, confirm_s: 0, recovery_s: 0, remind: false, armed });
    }
}
const base = { test_mode: testMode, suffix, store, now };
const messages = conditions.map((condition) => ({
    _vault_test: testMode, policy: msg.policy,
    vault: {
        ...base, ...condition,
        current: { phase: "healthy", incident_open: false, failure_started_at: null, recovery_started_at: null,
            last_notification_at: null, ...(states[condition.key] ?? {}), ...(condition.armed ? { armed: true } : {}) }
    }
}));
const summary = { _vault_test: testMode, vault: { ...base, report, fresh } };
return [messages, summary];
