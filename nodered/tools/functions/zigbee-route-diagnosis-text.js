const current = msg.zigbee_route_current;
if (msg.zigbee_route_event !== "route_recovery_failed" || !current?.path_evidence?.via_names?.length) return msg;
const device = msg.zigbee_route_device || current.device;
const path = current.path_evidence.via_names.join(" → ") + " → ";
const failed = current.configure_targets?.[current.configure_index] || device;
// The phone gets the text without the path; Home Assistant shows it.
const en = msg.notification.translations.en;
msg.notification.translations = { "pt-BR": { mobile_message: msg.notification.message }, en: { ...en, mobile_message: en.message } };
msg.notification.message += ` Último caminho conhecido: ${path}${device || "desconhecido"}. Etapa sem confirmação: ${failed || "desconhecido"}.`;
msg.notification.translations.en.message += ` Last known path: ${path}${device || "unknown"}. Unconfirmed step: ${failed || "unknown"}.`;
return msg;
