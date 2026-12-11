const kind = msg.storage_notification_kind ?? "collection_error";
const payload = msg.payload ?? {};
const { retries = payload.message?.match(/após (\d+) novas tentativas/)?.[1], code } = msg.storage_notification_facts ?? {};
const text = {
    collection_error: ["warning", "falha na leitura do storage",
        `Não foi possível obter métricas válidas após ${retries} novas tentativas. Isso não confirma defeito nem falta de espaço no disco. A coleta periódica continuará; nenhuma limpeza foi solicitada por esta falha.`,
        "disk metrics unavailable",
        `No valid metrics after ${retries ?? "several"} retries. A disk fault or low space is unconfirmed. Collection will continue. No cleanup was requested for this failure.`],
    collection_recovery: ["resolved", "leitura do storage normalizada",
        "A coleta voltou a fornecer métricas válidas. O incidente de leitura foi encerrado.",
        "disk metrics restored", "Valid disk metrics are available again. The collection incident is closed."],
    maintenance_error: ["critical", "falha na manutencao",
        `A manutencao segura de storage falhou (codigo ${code}). Nenhuma etapa adicional foi executada; revise o log do flow Storage Health.`,
        "storage maintenance failed", `Safe storage maintenance failed (code ${code}). No further steps ran. What to do: Check the Storage Health flow log.`]
}[kind];
if (text) {
    const [severity, title, message, titleEn, messageEn] = text;
    msg.payload = { ...payload, severity, title: payload.title ?? "Raspberry Pi - " + title, message: payload.message ?? message,
        translations: { en: { title: "Raspberry Pi: " + titleEn, message: messageEn } } };
}
return msg;
