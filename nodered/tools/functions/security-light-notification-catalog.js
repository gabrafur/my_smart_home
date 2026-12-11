const data = msg._light_availability;
const payload = msg.payload;
const test = data.test_mode === true;
const prefix = test ? "[TESTE] " : "";
const title = test ? "Casa inteligente — TESTE" : "Casa inteligente";
const enTitle = test ? "TESTE — Security lighting" : "Security lighting";
let copy;
if (data.output === 0) {
    msg.security_light_notice = {
        on: {
            title, message: prefix + "O refletor da garagem foi ligado.", severity: "info",
            translations: { en: { title: `${enTitle}: floodlight on`, message: prefix + "The garage floodlight was turned on." } }
        },
        pending: {
            title, message: prefix + "O comando para ligar o refletor foi enviado enquanto ele estava indisponível; aguardando confirmação.",
            severity: "warning", translations: { en: { title: `${enTitle}: awaiting confirmation`,
                message: prefix + "The command to turn on the garage floodlight was sent while it was unavailable. Confirmation is pending." } }
        }
    };
    // The adapter uses the final flag after markActive rereads physical state.
    copy = payload.actuator_confirmation_pending === true ? msg.security_light_notice.pending : msg.security_light_notice.on;
} else {
    const reasons = {
        "entidade Zigbee unavailable": "the Zigbee device is unavailable",
        "entidade Zigbee unknown": "the Zigbee device state is unknown",
        "estado físico do refletor está stale": "the floodlight state is out of date",
        "estado físico não reconciliado": "the floodlight state could not be verified"
    };
    const reason = reasons[payload.reflector_error] ?? reasons["estado físico não reconciliado"];
    copy = {
        title: title + " — erro no refletor",
        message: `${prefix}Erro no refletor da garagem: ${payload.reflector_error}. ` +
            "Os triggers e as condições foram satisfeitos; o refletor SERIA LIGADO, " +
            "mas o comando não foi enviado porque o atuador não está disponível.",
        severity: "warning",
        translations: { en: {
            title: enTitle + ": floodlight unavailable",
            message: `${prefix}Garage floodlight error: ${reason}. ` +
                "The lighting conditions were met, but no command was sent because the device is unavailable."
        } }
    };
    payload.message = copy.message;
}
msg.notification_copy = copy;
return msg;
