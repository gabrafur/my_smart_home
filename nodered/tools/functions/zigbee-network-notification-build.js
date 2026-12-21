const state = msg.zigbee_state;
const done = msg.zigbee_event === "network_recovery";
const remind = msg.zigbee_event === "network_reminder";
const bridge = state.kind === "bridge";


const stamp = " " + msg.zigbee_now_iso + " · " + state.incident_id;
const sec = msg.policy.recovery_confirmation_s;
const [sub, fact, subEn, factEn] = done ? bridge ? [
    "ponte disponível", "Ponte estável há " + sec + " s. O que fazer: nenhuma ação.",
    "bridge available", "Bridge stable for " + sec + " s. What to do: no action needed."
] : [
    "observação restabelecida", "Amostra nova e " + sec + " s estáveis. Coleta normal. O que fazer: nenhuma ação.",
    "observation restored", "New sample and " + sec + " s stable. Monitoring resumed. What to do: no action needed."
] : bridge ? [
    "ponte indisponível", (msg.collection_restored ? "Observação restabelecida. " : state.loss ? "Sem dados recentes. " : "") +
        "A ponte caiu. Comandos podem falhar. O que fazer: se a parada foi planejada, aguarde. Senão, confira energia e conexão do coordenador.",
    "bridge unavailable", (msg.collection_restored ? "Observation restored. " : state.loss ? "Observation lost. " : "") +
        "Bridge reported offline. Commands may fail. What to do: if planned, wait. Otherwise check coordinator power and connection."
] : [
    "perda de observação", "Sem coleta. Ponte em estado incerto. O que fazer: verifique o MQTT.",
    "observation lost", "No sample. Bridge status unknown. What to do: check MQTT."
];
const ids = done ? { id: "zigbee_network_recovered", dismiss_id: "zigbee_network_failure" }
    : { id: "zigbee_network_failure" };
msg.observer_alert = { audience: "owner" };
msg.notification = { ...ids, severity: done ? "resolved" : "critical",
    title: "Zigbee: " + (remind ? "lembrete de " : "") + sub,
    message: fact + stamp,
    translations: { en: { title: "Zigbee: " + (remind ? "reminder · " : "") + subEn,
        message: factEn + stamp } } };
return msg;
