const notification = msg.notification;
const operation = notification?.operation;
const translationEn = notification?.translations?.en;
// A malformed translation never blocks an alert: the pt-BR text is used instead.
const validTranslation =
    (notification?.translations !== undefined && (
        notification.translations !== null && typeof notification.translations === "object" &&
        translationEn !== null && typeof translationEn === "object" &&
        typeof translationEn.message === "string" && translationEn.message.length > 0 &&
        (translationEn.title === undefined || typeof translationEn.title === "string")
    ));
const validBase =
    notification !== null &&
    typeof notification === "object" &&
    !Array.isArray(notification) &&
    typeof notification.source === "string" &&
    notification.source.length > 0 &&
    typeof notification.notification_id === "string" &&
    notification.notification_id.length > 0 &&
    ["queued", "immediate"].includes(notification.delivery) &&
    ["create", "dismiss"].includes(operation);
const validCreate = operation !== "create" || (
    typeof msg.payload === "string" &&
    msg.payload.length > 0 &&
    typeof notification.title === "string" &&
    notification.title.length > 0
);

if (!validBase || !validCreate) {
    msg._notification_hub_failure_reason = "invalid_persistent_contract";
    return [null, msg];
}

// Presentation only (docs/NOTIFICACOES_PADRAO.md): pt-BR and en versions;
// the delivery node picks the recipient's language. Commands/dismiss carry no text.
if (operation === "create") {
    msg._notification_hub_formatted = notificationFormatBoth({
        channel: "persistent", title: notification.title, message: msg.payload,
        translations: validTranslation ? notification.translations : undefined, severity: notification.severity,
        source: notification.source, test: notification.test_mode === true
    });
} else delete msg._notification_hub_formatted;
return [msg, null];
