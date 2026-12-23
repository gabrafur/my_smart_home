if (msg._observer_delivery_test === true) {
    msg._observer_delivery_copy = {
        title: "TESTE — Monitor global do Node-RED",
        message: "TESTE de entrega do canal central de falhas do Node-RED via Home Assistant.",
        severity: "info",
        translations: { en: {
            title: "TESTE — Node-RED: global monitor",
            message: "TESTE — Delivery check for the central Node-RED failure alerts via Home Assistant."
        } }
    };
    return msg;
}

const alert = msg.alert;
if (!alert?.title || !alert?.message) return msg;
const payload = msg.payload ?? {};
const kind = payload.observer_kind;
const domainLabels = { hacs: "HACS", homekit: "HomeKit", icloud: "iCloud", mqtt: "MQTT", ipp: "IPP", tuya: "Tuya" };
const domain = payload.integration_domain;
const facts = alert.copy_facts ?? (typeof domain === "string" ? {
    domain: domainLabels[domain] ?? domain.split("_").filter(Boolean)
        .map((part) => part[0].toUpperCase() + part.slice(1)).join(" "),
    state: payload.integration_state,
    minutes: Math.max(1, Math.round((Date.parse(payload.policy_decided_at) - Date.parse(payload.first_detected_at)) / 60000)),
    reminder: payload.integration_reminder === true
} : null);
const elapsedText = (total, locale) => {
    const parts = [["day", Math.floor(total / 1440)], ["hour", Math.floor(total / 60) % 24], ["minute", total % 60]]
        .filter(([, value]) => value > 0)
        .map(([unit, value]) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value));
    return new Intl.ListFormat(locale, { type: "conjunction" }).format(parts);
};
if (typeof domain === "string" && Number.isFinite(facts.minutes)) {
    const duration = elapsedText(facts.minutes, "pt-BR");
    if (kind === "integration_optional_unavailable") {
        alert.message = alert.message.replace("impressora IPP.", `impressora IPP há ${duration}.`);
    } else if (kind === "integration_failure") {
        alert.message = alert.message.replace(/há [0-9.]+ min\./, `há ${duration}.`);
    }
}
const classifications = {
    "autenticação": "an authentication error", timeout: "a timeout",
    "interrupção": "an interruption", "indisponibilidade": "an unavailable dependency",
    "erro de execução": "an execution error"
};
const error = (f) => ["critical", "Node-RED: flow failed",
    `The “${f.node}” node in “${f.flow}” encountered ${classifications[f.classification] ?? "an error"}. ` +
    `Where to look: open the “${f.flow}” tab in Node-RED and check that node. ` +
    `This error will only be reported again after ${f.reminderHours} hours.`];
const unavailable = {
    home_assistant: ["critical", "Node-RED: lost Home Assistant connection",
        "The flows lost their connection to Home Assistant for the configured confirmation period. " +
        "Queued calls will resume and this push will be sent when the connection returns."],
    mqtt: ["critical", "Node-RED: lost MQTT connection",
        "The flows lost their connection to the MQTT broker for the configured confirmation period. " +
        "What to do: check Mosquitto and the local network."]
};
const nodeUnavailable = (f) => unavailable[f.kind] ?? ["warning", "Node-RED: node unavailable",
    `The “${f.node}” node in “${f.flow}” has been failing for at least ${f.confirmSeconds} seconds.`];
const integration = (f) => ["critical",
    f.reminder ? `Home Assistant: ${f.domain} still failing` : `Home Assistant: ${f.domain} failed`,
    `The ${f.domain} integration has been in the “${f.state}” state for ${elapsedText(f.minutes, "en")}. ` +
    "What to do: open Settings → Devices & services in Home Assistant to inspect or reauthenticate the integration."];
const templates = {
    node_error: error,
    node_unavailable: nodeUnavailable,
    integration_failure: integration,
    integration_optional_unavailable: (f) => ["warning", "IPP printer: unavailable",
        `Home Assistant has been unable to reach the IPP printer for ${elapsedText(f.minutes, "en")} and will keep trying. ` +
        `The printer may be off. What to do: if it is on and you need it, check the network connection. Diagnostic state: ${f.state}.`],
    integration_recovery: (f) => ["resolved", `Home Assistant: ${f.domain} recovered`,
        `The ${f.domain} integration returned to the “loaded” state. The previous incident was closed.`]
};

const validEnglish = (copy) => typeof copy?.title === "string" && copy.title.trim() &&
    typeof copy.message === "string" && copy.message.trim();
let en = validEnglish(alert.translations?.en) ? alert.translations.en : null;
if (en && kind === "integration_failure" && domain === "smlight" && Number.isFinite(facts.minutes)) {
    en = { ...en, message: en.message.replace(/for [0-9]+ min\./, `for ${elapsedText(facts.minutes, "en")}.`) };
}
let severity = alert.severity;
if (!en && kind === "notification_hub_failure") {
    const channel = { mobile: "mobile", alexa: "Alexa", persistent: "persistent" }[payload.notification_channel] ?? "notification";
    en = {
        title: `Notification hub: ${channel} delivery failed`,
        message: `The hub could not deliver a notification requested by ${payload.notification_source ?? "an unknown flow"}. ` +
            "What to do: check Node-RED and its connection to Home Assistant."
    };
    severity = "critical";
} else if (!en && payload.incident_key === "eva_private_transport_unconfirmed") {
    const recovered = payload.persistent_notification_operation === "dismiss";
    en = recovered ? {
        title: "Eva: private delivery confirmed",
        message: "The transport confirmed the revision again. The Home Assistant notice was cleared."
    } : {
        title: "Eva: private delivery unconfirmed",
        message: "The private transport did not confirm the technical notice within the configured time. " +
            "The notice is still queued. What to do: check the existing receipt before retrying."
    };
    severity = recovered ? "resolved" : "warning";
} else if (!en && facts && !alert.copy_kind && Object.hasOwn(templates, kind)) {
    const ippPending = kind === "integration_failure" && domain === "ipp" &&
        payload.integration_state === "setup_retry" && Number.isFinite(facts.minutes);
    if (ippPending) {
        const prefix = alert.title.startsWith("TESTE — ") ? "TESTE — " : "";
        alert.title = prefix + "Impressora: conexão IPP pendente";
        alert.message = `O Home Assistant tenta conectar à impressora há ${elapsedText(facts.minutes, "pt-BR")}. ` +
            "O estado da impressora pode estar desatualizado. O que fazer: confira se ela está ligada e na rede. " +
            "Se a falha persistir, consulte a integração IPP em Configurações → Dispositivos e serviços.";
    }
    const [level, title, message] = ippPending ? ["critical", "Printer: IPP connection pending",
        `Home Assistant has been trying to connect to the printer for ${elapsedText(facts.minutes, "en")}. ` +
        "The printer status may be outdated. What to do: check printer power and network access. " +
        "If the issue persists, check IPP under Settings → Devices & services."] : templates[kind](facts);
    severity ??= level;
    en = { title, message };
}
if (!en) return msg;
const title = alert.title.startsWith("TESTE — ") && !en.title.startsWith("TESTE — ") ? `TESTE — ${en.title}` : en.title;
const since = alert.audience_escalated_since ?? facts?.escalatedAt;
const escalation = since ?
    ` Eva has been receiving reports of this error since ${since}, and it is still occurring.` : "";
const deferral = !msg._maintenance_released ? "" : msg._maintenance_morning
    ? " The push was held overnight. The Home Assistant notice was created when the failure occurred."
    : " The push was held during overnight maintenance. The condition was still active when the window ended.";
msg.alert = { ...alert, severity, translations: { en: { title, message: en.message + escalation + deferral } } };
return msg;
