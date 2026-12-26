const { role, current, now, store, suffix, test_mode: testMode } = msg.vpn;
// The revision advances only when a notice is built. An evaluation that began before that notice,
// or a message of an older version, stops here; the next cycle evaluates again.
const key = `vpn_monitor_state_v1${suffix}`;
const states = (store ? flow.get(key, store) : flow.get(key)) ?? {};
if (!role || (states[role]?.rev ?? 0) !== msg.vpn.rev) return null;
current.phase = "online";
current.incident_open = false;
current.last_recovery_at = new Date(now).toISOString();
current.last_outage_at = null;
current.last_notification_at = null;
current.recovery_started_at = null;
msg.vpn.rev = current.rev = msg.vpn.rev + 1;
const next = { ...states, [role]: current };
if (store) flow.set(key, next, store);
else flow.set(key, next);
const notification = {
    ...msg, _vpn_test: testMode, _vpn_side_effect: "notification",
    payload: { test_mode: testMode, observer_kind: "vpn_recovered", vpn_role: role },
    notification: {
        id: `vpn_${role}_recovered`, dismiss_id: `vpn_${role}_failure`
    }
};
return [notification, msg];
