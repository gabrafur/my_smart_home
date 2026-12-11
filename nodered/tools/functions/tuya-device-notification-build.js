const event = msg.tuya_event;
const device = msg.tuya_device;
const date = new Date(msg.tuya_now);
const when = date.toLocaleString("pt-BR");
const whenEn = date.toJSON() ?? "unknown";
const check = "Verifique energia, Wi-Fi e a integração Tuya no Home Assistant.";
const checkEn = "What to do: Check power, Wi-Fi, and Tuya in Home Assistant.";
const text = {
    down: ["warning", "Dispositivo Tuya indisponível",
        `O dispositivo Tuya “${device.name}” está indisponível há pelo menos ${msg.policy.failure_confirmation_s} segundos. Detectado em ${when}. ${check}`,
        "Tuya: device unavailable",
        `The Tuya device “${device.name}” has been unavailable for at least ${msg.policy.failure_confirmation_s} seconds. Detected at ${whenEn}. ${checkEn}`],
    reminder: ["warning", "Dispositivo Tuya continua indisponível",
        `O dispositivo Tuya “${device.name}” continua indisponível há pelo menos ${msg.policy.reminder_interval_h} horas. Novo lembrete em ${when}. ${check}`,
        "Tuya: device still unavailable",
        `The Tuya device “${device.name}” has been offline for at least ${msg.policy.reminder_interval_h} hours. Reminder at ${whenEn}. ${checkEn}`],
    recovery: ["resolved", "Dispositivo Tuya recuperado",
        `O dispositivo Tuya “${device.name}” voltou a ficar disponível e permaneceu estável por ${msg.policy.recovery_confirmation_s} segundos. Recuperado em ${when}.`,
        "Tuya: device back online",
        `The Tuya device “${device.name}” is available again and stayed stable for ${msg.policy.recovery_confirmation_s} seconds. Recovered at ${whenEn}.`]
}[event];
if (!text) return null;
const [severity, title, message, titleEn, messageEn] = text;
const ids = event === "recovery" ? { id: `${device.notification_key}_recovered`, dismiss_id: device.notification_key }
    : { id: device.notification_key };
msg.notification = { ...ids, title, message, severity, translations: { en: { title: titleEn, message: messageEn } } };
return msg;
