const { sourceName, errorMessage, reminderHours } = msg._observer_internal_notice;
const known = {
    eva_export_contract: [
        "O envio do aviso privado à Eva recusou um incidente de um tipo que não está na lista aceita. " +
            "Só esse espelho privado foi afetado; a correção é da manutenção selada da Eva.",
        "Eva’s private notification transport rejected an unsupported incident type. " +
            "Only the private copy was affected. Eva’s maintenance process handles the repair."
    ],
    eva_delivery_test_contract: [
        "O teste de entrega do aviso privado à Eva chegou fora do formato esperado.",
        "The private delivery test for Eva used an unexpected format."
    ]
};
const copy = Object.entries(known).find(([code]) => errorMessage.includes(code))?.[1];
const stepEn = sourceName === "nó desconhecido" ? "unknown node" : sourceName;
const detailEn = errorMessage === "erro desconhecido" ? "unknown error" : errorMessage;
const pt = copy ? `${copy[0]} Passo: “${sourceName}”.` :
    `O monitor que vigia os fluxos teve um erro interno no passo “${sourceName}”, então a vigilância desse passo pode ter ficado incompleta.`;
const en = copy ? `${copy[1]} Step: “${stepEn}”.` :
    `The flow monitor encountered an internal error in “${stepEn}”. Monitoring for that step may be incomplete.`;
// Phone text: the technical detail is cut to what fits; Home Assistant keeps all of it.
const short = (text, detail, where) => {
    const room = 236 - [...text].length - [...where].length;
    return text + ([...detail].length > room ? [...detail].slice(0, room - 1).join("").trimEnd() + "…" : detail) + where;
};
const shortPt = copy ? copy[0] : short(`O monitor dos fluxos falhou em “${sourceName}”. Motivo: `, errorMessage, ". Onde olhar: aba observabilidade_global do Node-RED.");
const shortEn = copy ? copy[1] : short(`The flow monitor failed in “${stepEn}”. Reason: `, detailEn, ". Where to look: the observabilidade_global tab in Node-RED.");
msg.alert = {
    title: "Falha no monitor global do Node-RED",
    message: `${pt} Detalhe técnico: ${errorMessage}. O mesmo erro só será avisado de novo daqui a ${reminderHours} horas.`,
    severity: "critical",
    translations: { "pt-BR": { mobile_message: shortPt }, en: {
        mobile_message: shortEn,
        title: "Node-RED: global monitor failed",
        message: `${en} Technical detail: ${detailEn}. This error will only be reported again after ${reminderHours} hours.`
    } }
};
return [msg, msg];
