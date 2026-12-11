const component = msg.zigbee_component;
const key = msg.zigbee_component_key;
const event = msg.zigbee_component_event;
const date = new Date(msg.zigbee_now);
const when = date.toLocaleString("pt-BR");
const at = date.toJSON() ?? "unknown";
const hours = msg.policy.reminder_interval_h;
const pending = msg.zigbee_component_route_context?.state === "pending";
const pt = `O componente Zigbee “${component}”`;
const en = `The Zigbee component “${component}”`;
const text = {
    down: ["indisponível", `${pt} ficou indisponível em ${when}. Verifique alimentação, alcance, bateria e a malha Zigbee.`,
        "unavailable", `${en} went offline at ${at}. What to do: Check power, range, battery, and mesh.`],
    recovery: ["recuperado", `${pt} voltou a ficar disponível em ${when}.` +
        (pending ? " O incidente de rota permanece aberto; o funcionamento dos comandos não está comprovado." : ""),
        "back online", `${en} came back online at ${at}.` +
        (pending ? " The route incident remains open and command delivery is unconfirmed." : "")],
    reminder: ["continua indisponível", `${pt} continua indisponível há pelo menos ${hours} horas. Novo lembrete em ${when}.`,
        "still unavailable", `${en} has been offline for at least ${hours} hours. Reminder at ${at}.`]
}[event];
if (!text) return null;
const recovery = event === "recovery";
msg.notification = {
    id: `zigbee_component_${recovery ? "recovered_" : ""}${key}`,
    ...(recovery ? { dismiss_id: `zigbee_component_${key}` } : {}),
    title: `Componente Zigbee ${text[0]}`, message: text[1],
    severity: recovery ? "resolved" : "warning",
    translations: { en: { title: `Zigbee component: ${text[2]}`, message: text[3] } }
};
return msg;
