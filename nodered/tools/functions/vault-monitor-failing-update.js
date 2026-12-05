const current = msg.vault.current;
const { key, reason } = msg.vault;
// A new lock reason, or one more failed rotation, is a change worth telling.
const changed = current.incident_open === true && (
    (key === "session" && current.notified_reason !== reason) ||
    (key === "rotation" && Number(reason) > Number(current.notified_reason ?? 0)));
current.phase = "failing";
msg.vault.reminder_due = msg.vault.remind === true && current.incident_open === true &&
    msg.vault.now - Number(current.last_notification_at ?? msg.vault.now) >= msg.policy.reminder_s * 1000;
msg.vault.notification_due = current.incident_open !== true || msg.vault.reminder_due || changed;
return msg;
