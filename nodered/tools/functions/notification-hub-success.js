const notification = msg.notification ?? {};
const acceptedAt = Date.now();
msg.notification_delivery = {
    version: 1,
    status: "accepted",
    channel: msg._notification_hub_channel,
    recipient: msg._notification_hub_recipient ?? null,
    recipients: Array.isArray(notification.recipients) ? [...notification.recipients] : [],
    target: msg._notification_hub_target ?? null,
    operation: notification.operation ?? null,
    source: notification.source ?? "unknown",
    accepted_at: acceptedAt,
    timing: notificationTimingObservation(msg._notification_timing, new Date(acceptedAt).toISOString())
};

const original = msg._notification_hub_context;
if (original && Object.hasOwn(original, "payload")) msg.payload = original.payload;
if (original?.had_notification === true) msg.notification = original.notification;
else delete msg.notification;
delete msg._notification_hub_context;
delete msg._notification_hub_channel;
delete msg._notification_hub_recipient;
delete msg._notification_hub_target;
delete msg._notification_hub_failure_reason;
delete msg._notification_hub_formatted;
delete msg._notification_hub_language;
return msg;
