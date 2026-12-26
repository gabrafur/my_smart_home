const notification = msg.notification;
const recipients = notification?.recipients;
const allowedRecipients = new Set(["resident_primary", "resident_secondary"]);
const allowedProfiles = new Set(["simple", "actionable", "background_command"]);
const translationEn = notification?.translations?.en;
// A malformed translation never blocks an alert: the pt-BR text is used instead.
const validTranslation =
    (notification?.translations !== undefined && (
        notification.translations !== null && typeof notification.translations === "object" &&
        translationEn !== null && typeof translationEn === "object" &&
        typeof translationEn.message === "string" && translationEn.message.length > 0 &&
        (translationEn.title === undefined || typeof translationEn.title === "string")
    ));
const validData = notification?.data === undefined || (
    notification.data !== null &&
    typeof notification.data === "object" &&
    !Array.isArray(notification.data)
);
const validRecipients = Array.isArray(recipients) &&
    recipients.length >= 1 &&
    recipients.length <= 2 &&
    new Set(recipients).size === recipients.length &&
    recipients.every((recipient) => allowedRecipients.has(recipient));
const valid =
    typeof msg.payload === "string" &&
    msg.payload.length > 0 &&
    notification !== null &&
    typeof notification === "object" &&
    !Array.isArray(notification) &&
    typeof notification.source === "string" &&
    notification.source.length > 0 &&
    allowedProfiles.has(notification.profile) &&
    validData &&
    validRecipients &&
    (notification.title === undefined || typeof notification.title === "string") &&
    (
        notification.profile !== "background_command" ||
        ["request_location_update", "clear_notification"].includes(msg.payload)
    );

if (!valid) {
    msg._notification_hub_failure_reason = "invalid_mobile_contract";
    return [null, msg];
}

msg._notification_hub_recipient_count = recipients.length;
// Presentation only (docs/NOTIFICACOES_PADRAO.md): pt-BR and en versions;
// the delivery node picks the recipient's language. Commands/dismiss carry no text.
if (notification.profile !== "background_command") {
    // Short phone text, when the producer sends one; Home Assistant keeps the full message.
    const short = (copy) => typeof copy?.mobile_message === "string" && copy.mobile_message ? copy.mobile_message : undefined;
    msg._notification_hub_formatted = notificationFormatBoth({
        channel: "mobile", title: notification.title, message: short(notification.translations?.["pt-BR"]) ?? msg.payload,
        translations: validTranslation ? { en: { ...translationEn, message: short(translationEn) ?? translationEn.message } } : undefined, severity: notification.severity,
        source: notification.source, test: notification.test_mode === true
    });
} else delete msg._notification_hub_formatted;
return [msg, null];
