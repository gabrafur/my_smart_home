const ack = msg.notificationAck;
const at = new Date(Number(ack?.at ?? Date.now())).toISOString();
const key = String(ack?.id);
const kind = msg.storage_notification_kind ??
    (key.endsWith(":collection_recovery") ? "collection_recovery" : key.endsWith(":collection_error") ? "collection_error" : "capacity");
const payload = msg.payload;
msg.payload = { ...payload, notification_id: kind.startsWith("collection_") ? "raspberry_storage_collection" : "raspberry_storage_alert",
    persistent_notification_operation: kind.endsWith("recovery") ? "dismiss" : "create",
    message: payload.message + "\n\nOcorrência: " + at };
if (payload.translations?.en) {
    const en = payload.translations.en;
    const labels = { repositorio: "repository", "backups operacionais do Home Assistant": "Home Assistant operational backups",
        "snapshots manuais do Home Assistant": "Home Assistant manual snapshots", "cache npm": "npm cache" };
    const message = en.message.replace(/Likely cause: ([^()]+) \(/g, (match, label) => labels[label] ? `Likely cause: ${labels[label]} (` : match);
    msg.payload.translations = { en: { ...en, message: message + "\n\nOccurred at: " + at } };
}
return msg;
