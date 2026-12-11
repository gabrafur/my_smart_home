const alert = msg.operational_alert;
const facts = alert.guardian_notice;
const en = alert.translations?.en;
if (facts?.overdue) {
    alert.title = "Guardião de memória do host sem resultado";
    alert.message = `O guardião de memória do host está sem resultado há ${facts.minutes} min; a memória não está sendo avaliada. ` +
        `Isto não indica falta de memória (última leitura: ${facts.available} MiB livres). ` +
        "Lentidão do cartão SD tem aviso próprio. Motivo: stale_result.";
    alert.severity = "warning";
    alert.translations = { ...alert.translations, en: {
        title: "Memory guardian: no recent result",
        message: `The server memory guardian has reported no result for ${facts.minutes} min, so memory is not being assessed. ` +
            `The last reading was ${facts.available} MiB free. SD card slowdowns have a separate notice. Reason: stale_result.`
    } };
} else {
    const item = alert.source === "atualizacoes_diarias" ? ` Item: ${alert.subject}.` : "";
    alert.message += item + (facts ? ` Status: ${facts.status}. Motivo: ${facts.reason}.` : "");
    if (en) alert.translations = { ...alert.translations, en: {
        ...en, message: en.message + item + (facts ? ` Status: ${facts.status}. Reason: ${facts.reason}.` : "")
    } };
}
return msg;
