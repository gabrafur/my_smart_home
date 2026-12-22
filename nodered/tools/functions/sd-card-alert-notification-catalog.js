const elapsedText = (total, locale) => {
    const parts = [["day", Math.floor(total / 1440)], ["hour", Math.floor(total / 60) % 24], ["minute", total % 60]]
        .filter(([unit, value]) => value > 0 || (total === 0 && unit === "minute"))
        .map(([unit, value]) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value));
    return new Intl.ListFormat(locale, { type: "conjunction" }).format(parts);
};
const { facts, checked_at: at } = msg._sd_card_alert;
msg.payload = "";
if (!facts) return msg;
const { disk, kind, stall, write_ms: ms, blocked, raise_after: raise, clear_after: clear } = facts;
const advice = {
    sd_card: ["Se isso se repetir, é sinal para voltar a rodar o sistema pelo SSD. ",
        "If this recurs, run the system from the SSD again. "],
    usb: ["Se isso se repetir, confira o cabo e o case USB do SSD, a fonte e os erros de disco no diagnóstico do servidor. ",
        "If this repeats, check the SSD cable and USB case, power supply, and server disk errors. "]
}[kind] ?? ["", ""];
const diskEn = disk.replace(/^cartão SD/, "SD card").replace(/^disco do sistema/, "system disk").replace(/^disco\b/, "disk");
const minutes = Math.round(stall / 60);
const statePt = stall ? `travou: o guardião ficou ${elapsedText(minutes, "pt-BR")} sem conseguir medir e voltou com o disco lento`
    : `respondeu devagar em ${raise} leituras seguidas`;
const stateEn = stall ? `stalled. The guardian missed ${elapsedText(minutes, "en")} and resumed with a slow disk`
    : `responded slowly for ${raise} consecutive readings`;
const atPt = at.replace("T", " ").replace("Z", "") + " UTC";
msg.payload = `O disco do sistema (${disk}) ${statePt} (escrita média de até ${ms} ms, ${blocked} processo(s) esperando o disco; desde ${atPt}). A casa pode ficar lenta ou travar por alguns minutos. Evite builds e validações pesadas agora. ${advice[0]}Este aviso some sozinho depois de ${clear} leituras normais.`;
Object.assign(msg.notification, {
    title: "Disco do sistema do Raspberry Pi lento",
    severity: stall ? "critical" : "warning",
    translations: { en: {
        title: "Raspberry Pi: system disk slow",
        message: `The system disk (${diskEn}) ${stateEn} (average write time up to ${ms} ms, ${blocked} tasks waiting on disk, since ${at}). The house may stall briefly. What to do: Avoid builds and heavy checks for now. ${advice[1]}This notice clears after ${clear} normal readings.`
    } }
});
return msg;
