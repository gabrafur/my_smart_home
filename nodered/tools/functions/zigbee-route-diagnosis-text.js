const current = msg.zigbee_route_current;
if (msg.zigbee_route_event !== "route_recovery_failed" || !current?.path_evidence?.via_names?.length) return msg;
const device = msg.zigbee_route_device || current.device;
const path = current.path_evidence.via_names.join(" → ") + " → ";
const failed = current.configure_targets?.[current.configure_index] || device;
msg.notification.message += ` Último caminho conhecido: ${path}${device || "desconhecido"}. Etapa sem confirmação: ${failed || "desconhecido"}.`;
msg.notification.translations.en.message += ` Last known path: ${path}${device || "unknown"}. Unconfirmed step: ${failed || "unknown"}.`;
return msg;
