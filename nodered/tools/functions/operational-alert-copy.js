const elapsedText = (total, locale) => {
    const parts = [["day", Math.floor(total / 1440)], ["hour", Math.floor(total / 60) % 24], ["minute", total % 60]]
        .filter(([unit, value]) => value > 0 || (total === 0 && unit === "minute"))
        .map(([unit, value]) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value));
    return new Intl.ListFormat(locale, { type: "conjunction" }).format(parts);
};
const alert = msg.operational_alert;
const facts = alert.guardian_notice;
const en = alert.translations?.en;
if (facts?.overdue) {
    alert.title = "Guardião de memória do host sem resultado";
    alert.message = `O guardião de memória do host está sem resultado há ${elapsedText(facts.minutes, "pt-BR")}; a memória não está sendo avaliada. ` +
        `Isto não indica falta de memória (última leitura: ${facts.available} MiB livres). ` +
        "Lentidão do cartão SD tem aviso próprio. Motivo: stale_result.";
    alert.severity = "warning";
    alert.translations = { ...alert.translations, en: {
        title: "Memory guardian: no recent result",
        message: `The server memory guardian has reported no result for ${elapsedText(facts.minutes, "en")}, so memory is not being assessed. ` +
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
