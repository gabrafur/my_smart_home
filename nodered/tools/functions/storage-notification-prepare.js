const ack = msg.notificationAck;
const at = new Date(Number(ack?.at ?? Date.now())).toISOString();
const key = String(ack?.id);
const kind = msg.storage_notification_kind ??
    (key.endsWith(":collection_recovery") ? "collection_recovery" : key.endsWith(":collection_error") ? "collection_error" : "capacity");
const payload = msg.payload;
const bytes = msg.storage_external_review_bytes;
const reviewSize = (locale) => (bytes / 1048576).toLocaleString(locale, { maximumFractionDigits: 1 }) + " MiB";
const reviewPt = bytes ? ` Há ${reviewSize("pt-BR")} em temporários para revisão. A falta de espaço pode afetar gravações.\n\nO que fazer: Peça ao MCP Raspberry: projetos e serviços para revisar os candidatos. Autorize a limpeza após conferir a proposta.` : "";
const reviewEn = bytes ? ` There are ${reviewSize("en")} of temporary files to review. Low space may affect writes.\n\nWhat to do: Ask the Raspberry projects and services MCP to review the candidates. Authorize cleanup after checking the proposal.` : "";
// Phone text (240 characters): without the time, then without change and cause when there is something to review.
const details = / (?:Variação|Change): .+? (?:em|in) 24 h\.| (?:Causa provável|Likely cause): .+? (?:em|in) 24 h\)\.| A limpeza segura .+$| Safe cleanup .+$/g;
const phone = (full, base, review) => [full, ...(review ? [] : [base])].find((text) => [...text].length <= 238) ?? base.replace(details, "") + review;
const shortPt = bytes ? ` Há ${reviewSize("pt-BR")} em temporários. O que fazer: peça ao MCP Raspberry para revisar e autorize a limpeza.` : "";
const shortEn = bytes ? ` ${reviewSize("en")} of temporary files. What to do: ask the Raspberry MCP to review them, then authorize cleanup.` : "";
msg.payload = { ...payload, notification_id: kind.startsWith("collection_") ? "raspberry_storage_collection" : "raspberry_storage_alert",
    persistent_notification_operation: kind.endsWith("recovery") ? "dismiss" : "create",
    message: payload.message + reviewPt + "\n\nOcorrência: " + at };
if (payload.translations?.en) {
    const en = payload.translations.en;
    const labels = { repositorio: "repository", "backups operacionais do Home Assistant": "Home Assistant operational backups",
        "snapshots manuais do Home Assistant": "Home Assistant manual snapshots", "cache npm": "npm cache" };
    const message = en.message.replace(/Likely cause: ([^()]+) \(/g, (match, label) => labels[label] ? `Likely cause: ${labels[label]} (` : match);
    const fullEn = message + reviewEn + "\n\nOccurred at: " + at;
    msg.payload.translations = {
        "pt-BR": { mobile_message: phone(msg.payload.message, payload.message, shortPt) },
        en: { ...en, message: fullEn, mobile_message: phone(fullEn, message, shortEn) }
    };
}
return msg;
