// Protocol adapter: called only on the successful output of each service call.
// A mobile pair produces one record per accepted leg, even on partial failure.
const notification = msg.notification ?? {};
const channel = msg._notification_hub_channel;
if (!["mobile", "alexa", "persistent"].includes(channel)) {
    node.error("NOTIFICATION_HISTORY_INVALID_CHANNEL", { _msgid: msg._msgid });
    return null;
}
// Record what was actually sent: the version in the recipient's language.
const sent = msg._notification_hub_formatted?.[msg._notification_hub_language];
const simulated = notification.test_mode === true && notification.delivery_under_test !== true;
const acceptedAt = new Date().toISOString();
const record = {
    version: 1,
    accepted_at: acceptedAt,
    timing: notificationTimingObservation(msg._notification_timing, acceptedAt),
    status: simulated ? "simulated" : "accepted",
    channel,
    source: notification.source,
    recipient: msg._notification_hub_recipient ?? null,
    target: msg._notification_hub_target ?? null,
    operation: notification.operation ?? "notify",
    profile: notification.profile ?? null,
    notification_id: notification.notification_id ?? null,
    title: sent?.title ?? notification.title ?? null,
    message: channel === "alexa" && Object.hasOwn(notification.data ?? {}, "message")
        ? notification.data.message : (sent?.message ?? msg.payload),
    severity: msg._notification_hub_formatted?.severity ?? null,
    language: sent ? msg._notification_hub_language : null,
    translation_missing: msg._notification_hub_formatted?.translation_missing ?? null,
    data: notification.data ?? null,
    correlation_id: msg._msgid ?? null,
    delivery_under_test: notification.delivery_under_test === true
};
// Do not carry the caller context, credentials or unrelated residential state.
const entry = { payload: JSON.stringify(record) };
if (simulated) {
    entry.notification_delivery = { simulated: true, dispatched: false, channel, timing: record.timing,
        run_id: typeof msg._notification_timing_test_run_id === "string" &&
            /^[a-f0-9]{32}$/.test(msg._notification_timing_test_run_id) ? msg._notification_timing_test_run_id : null };
    return [null, entry];
}
entry.filename = `/data/notification-history/${channel}/${acceptedAt.slice(0, 13)}.jsonl`;
return [entry, null];
