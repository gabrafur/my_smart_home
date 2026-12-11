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
    `The ${f.domain} integration has been in the “${f.state}” state for ${f.minutes} min. ` +
    "What to do: open Settings → Devices & services in Home Assistant to inspect or reauthenticate the integration."];
const templates = {
    node_error: error,
    node_unavailable: nodeUnavailable,
    integration_failure: integration,
    integration_optional_unavailable: (f) => ["warning", "IPP printer: unavailable",
        "Home Assistant could not reach the IPP printer and will keep trying. " +
        `The printer may be off. What to do: if it is on and you need it, check the network connection. Diagnostic state: ${f.state}.`],
    integration_recovery: (f) => ["resolved", `Home Assistant: ${f.domain} recovered`,
        `The ${f.domain} integration returned to the “loaded” state. The previous incident was closed.`]
};

let en = alert.translations?.en;
let severity = alert.severity;
if (!en && facts && Object.hasOwn(templates, kind)) {
    const [level, title, message] = templates[kind](facts);
    severity ??= level;
    en = { title: alert.title.startsWith("TESTE — ") ? `TESTE — ${title}` : title, message };
}
if (typeof en?.title !== "string" || typeof en?.message !== "string") return msg;
const escalation = facts?.escalatedAt ?
    ` Eva has been receiving reports of this error since ${facts.escalatedAt}, and it is still occurring.` : "";
const deferral = !msg._maintenance_released ? "" : msg._maintenance_morning
    ? " The push was held overnight. The Home Assistant notice was created when the failure occurred."
    : " The push was held during overnight maintenance. The condition was still active when the window ended.";
msg.alert = { ...alert, severity, translations: { en: { ...en, message: en.message + escalation + deferral } } };
return msg;
