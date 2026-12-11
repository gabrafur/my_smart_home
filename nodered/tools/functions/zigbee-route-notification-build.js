const current = msg.zigbee_route_current || {};
const device = msg.zigbee_route_device || current.device;
const pt = device || "desconhecido";
const en = device || "unknown";
const id = `zigbee_route_${msg.zigbee_route_key}`;
const date = new Date(msg.zigbee_route_now);
const when = date.toLocaleString("pt-BR");
const at = date.toJSON() ?? "unknown";
const max = msg.policy.route_recovery_max_attempts;
const stable = msg.policy.route_stability_s;
const event = msg.zigbee_route_event;
if (event === "route_recovery_failed" && !(current.attempts >= max)) return null;
const text = {
    route_failure: ["warning", "Falha de rota Zigbee",
        `O dispositivo Zigbee “${pt}” apresentou ${current.last_error || "falha de comunicação"} em ${when}. A recuperação automática foi iniciada (tentativa 1 de ${max}).`,
        "Zigbee: route failed",
        `“${en}”: ${current.last_error || "fault"} at ${at}. Recovery started (1 of ${max}).`],
    route_recovery_failed: ["warning", "Recuperação Zigbee não concluída",
        `“${pt}” continua sem rota após ${current.attempts} tentativas. O processo automático foi encerrado; verifique a alimentação e a malha Zigbee.`,
        "Zigbee: recovery failed",
        `“${en}” still has no route after ${current.attempts} attempts. Recovery stopped. Check power and mesh.`],
    route_recovery: ["resolved", "Rota Zigbee recuperada",
        `O dispositivo Zigbee “${pt}” voltou a publicar dados após ${stable} segundos sem nova falha de rota. Recuperação confirmada em ${when}.`,
        "Zigbee: route restored",
        `“${en}” reported again after ${stable} seconds without route errors. Recovered at ${at}.`]
}[event];
if (!text) return null;
const [severity, title, message, titleEn, messageEn] = text;
msg.notification = { id, title, message, severity, translations: { en: { title: titleEn, message: messageEn } } };
if (event === "route_recovery") {
    msg.notification.id += "_recovered";
    msg.notification.dismiss_id = id;
}
return msg;
