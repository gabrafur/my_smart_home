const { current, now, test_mode: testMode } = msg.vpn;
current.incident_open = true;
current.last_notification_at = now;
current.last_outage_at = current.last_outage_at ?? new Date(current.failure_started_at).toISOString();
const notification = {
    ...msg, _vpn_test: testMode, _vpn_side_effect: "notification",
    payload: { test_mode: testMode, observer_kind: "vpn_unavailable", vpn_role: "vpn_primary" },
    notification: { id: "vpn_vpn_primary_failure" }
};
return [notification, msg];
