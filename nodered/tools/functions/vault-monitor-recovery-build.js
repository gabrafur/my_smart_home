const { key, now, test_mode: testMode, current } = msg.vault;
current.phase = "healthy";
current.incident_open = false;
current.last_recovery_at = new Date(now).toISOString();
current.last_notification_at = null;
current.notified_reason = null;
current.recovery_started_at = null;
const notification = {
    ...msg, _vault_test: testMode, _vault_side_effect: "notification",
    payload: { test_mode: testMode, observer_kind: `vault_${key}_recovered` },
    notification: { id: `vault_${key}_recovered`, dismiss_id: `vault_${key}_failure` }
};
return [notification, msg];
