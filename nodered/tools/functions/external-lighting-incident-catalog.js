if (!msg.alert) return msg;
const labels = { lampada_varanda: "porch light", lampadas_garagem: "garage lights",
    refletores_jardim: "garden floodlights", abajour_sala_de_estar: "living-room lamp" };
const causes = { nwk_no_route: "no Zigbee route", mac_no_ack: "no device response",
    mac_channel_access_failure: "radio channel busy", delivery_failed: "delivery failed", timeout: "timed out" };
const targetNotice = msg.external_target_notice;
if (targetNotice) {
    const { id, label, kind, code } = targetNotice;
    const pt = { nwk_no_route: 'sem rota na rede Zigbee', mac_no_ack: 'sem resposta do aparelho',
        mac_channel_access_failure: 'canal ocupado', delivery_failed: 'falha de entrega', timeout: 'tempo esgotado',
        no_response: 'sem resposta no prazo' };
    const name = labels[id];
    const copy = {
        failure: ['Iluminação externa: lâmpada sem confirmação',
            `${label} (${pt[code]}) não confirmou o comando. O comando não foi repetido. O que fazer: verifique a energia e a rota Zigbee.`,
            'Outdoor lighting: command unconfirmed',
            `${name} (${causes[code] ?? 'no response by deadline'}). The command was not repeated. What to do: check power and the Zigbee route.`],
        entered: [`Temporariamente fora de serviço: ${label}`,
            `Falhas consecutivas (${pt[code]}). Avisos pausados até novo contato Zigbee. O que fazer: verifique a alimentação e a rota.`,
            `Temporarily out of service: ${name}`, 'Repeated failures. Alerts paused until Zigbee contact. What to do: check power and routing.'],
        returned: [`Iluminação: ${label} voltou à rede Zigbee`,
            'Contato restabelecido. O estado da luz ainda não foi confirmado. O que fazer: aguarde a próxima execução programada.',
            `Lighting: ${name} rejoined Zigbee`, 'Contact restored. Light state is unconfirmed. What to do: wait for the next scheduled run.'],
        confirmed: ['Iluminação: comando confirmado', 'Estado confirmado. Aviso encerrado. O que fazer: nenhuma ação.',
            'Lighting: command confirmed', 'State confirmed. Notice closed. What to do: no action needed.']
    }[kind];
    const [title, message, titleEn, messageEn] = copy;
    msg.alert = { audience: 'owner', title, message, severity: msg.payload.recovery ? 'resolved' : 'warning',
        translations: { en: { title: titleEn, message: messageEn } } };
    return msg;
}
const recovered = msg.payload.recovery === true || msg.payload.persistent_notification_operation === "dismiss";
const expected = targetNotice?.expected ?? msg.external_confirmation?.devices[0]?.expected;
const intention = expected === "on" ? "on" : "off";
let title;
let message;
let short; // phone text; Home Assistant keeps the state of each light
if (recovered) {
    title = "Outdoor lighting: state confirmed";
    message = "All affected devices reported the expected state after the latest command.";
} else {
    title = "Outdoor lighting: unexpected state";
    const mismatch = msg.external_confirmation.devices.filter((device) => device.reason === "mismatch")
        .map((device) => `${labels[device.id]} reported ${device.state} instead of ${device.expected}`);
    message = `The command to turn ${intention} could not be confirmed. ${mismatch.join(". ")}. ` +
        "The command was not repeated. What to do: check the affected device.";
    const wrong = msg.external_confirmation.devices.filter((device) => device.reason === "mismatch");
    short = [`Estas luzes não confirmaram o comando de ${intention === "on" ? "ligar" : "desligar"}: ${wrong.map((device) => device.label).join(", ")}. O comando não foi repetido. O que fazer: confira os aparelhos.`,
        `These lights did not confirm the command to turn ${intention}: ${wrong.map((device) => labels[device.id]).join(", ")}. The command was not repeated. What to do: check them.`];
}
if (msg.payload.test_mode === true && msg.alert.title.startsWith("TESTE")) {
    title = "TESTE — " + title;
    message = "TESTE: " + message;
    short = short?.map((text) => "TESTE: " + text);
}
msg.alert.severity = recovered ? "resolved" : "warning";
msg.alert.translations = { ...(short && { "pt-BR": { mobile_message: short[0] } }), en: { title, message, ...(short && { mobile_message: short[1] }) } };
return msg;
