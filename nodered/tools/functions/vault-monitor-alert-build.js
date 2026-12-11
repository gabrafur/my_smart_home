const { key, reason, now, test_mode: testMode, current } = msg.vault;
current.incident_open = true;
current.last_notification_at = now;
current.notified_reason = reason;
const notification = {
    ...msg, _vault_test: testMode, _vault_side_effect: "notification",
    payload: { test_mode: testMode, observer_kind: `vault_${key}_failure` },
    notification: { id: `vault_${key}_failure` }
};
return [notification, msg];
