const event = msg.zigbee_event;
const date = new Date(msg.zigbee_now);
const when = date.toLocaleString("pt-BR");
const whenEn = date.toJSON() ?? "unknown";
const text = {
    network_down: ["critical", "Falha na rede Zigbee",
        `A rede Zigbee está indisponível. O Zigbee2MQTT perdeu a conexão com a antena/coordenador ou parou de funcionar. Detectado em ${when}.`,
        "Zigbee: network down",
        `The Zigbee network is unavailable. Zigbee2MQTT lost its connection to the coordinator or stopped working. Detected at ${whenEn}.`],
    network_reminder: ["critical", "Falha na rede Zigbee persiste",
        `A rede Zigbee continua indisponível há pelo menos ${msg.policy.reminder_interval_h} horas. Novo lembrete em ${when}. Verifique o Zigbee2MQTT, a antena/coordenador e a conexão MQTT.`,
        "Zigbee: network still down",
        `The Zigbee network has been unavailable for at least ${msg.policy.reminder_interval_h} hours. Reminder at ${whenEn}. What to do: Check Zigbee2MQTT, the coordinator, and the MQTT connection.`],
    network_recovery: ["resolved", "Rede Zigbee recuperada",
        `A rede Zigbee voltou a funcionar e permaneceu conectada por ${msg.policy.recovery_confirmation_s} segundos. Recuperada em ${when}.`,
        "Zigbee: network restored",
        `The Zigbee network is working again and stayed connected for ${msg.policy.recovery_confirmation_s} seconds. Recovered at ${whenEn}.`]
}[event];
if (!text) return null;
const [severity, title, message, titleEn, messageEn] = text;
const ids = event === "network_recovery" ? { id: "zigbee_network_recovered", dismiss_id: "zigbee_network_failure" }
    : { id: "zigbee_network_failure" };
msg.notification = { ...ids, title, message, severity, translations: { en: { title: titleEn, message: messageEn } } };
return msg;
