const notification = msg.notification ?? {};
const channel = String(msg._notification_hub_channel ?? "unknown");
const source = String(notification.source ?? "unknown").slice(0, 100);
const detail = String(
    msg._notification_hub_failure_reason ??
    msg._notification_hub_prior_failure ??
    msg.error?.message ??
    "channel_service_failed"
).replace(/[\r\n]+/g, " ").slice(0, 180);

msg.notification_delivery = {
    version: 1,
    status: "failed",
    channel,
    recipient: msg._notification_hub_recipient ?? null,
    target: msg._notification_hub_target ?? null,
    operation: notification.operation ?? null,
    source,
    reason: detail,
    failed_at: Date.now()
};
msg.error ??= {
    message: detail,
    source: { id: `notification_hub_${channel}`, type: "notification-hub" }
};
node.status({ fill: "red", shape: "ring", text: `${channel}: entrega falhou` });
node.warn(`NOTIFICATION_HUB_FAILED channel=${channel} source=${source}`);

const readiness = typeof global !== "undefined" && typeof global.get === "function"
    ? global.get("startup_readiness_v1", "memoryOnly")
    : null;
const internetState = String(readiness?.internet_state ?? "unknown").toLowerCase();
const expectedWanFailure = channel === "mobile" &&
    new Set(["offline", "recovering"]).has(internetState);

const observer = source === "observabilidade_global" || expectedWanFailure ? null : {
    observer_alert: { audience: "owner" },
    payload: {
        observer_kind: "notification_hub_failure",
        incident_key: `${channel}:${source}`,
        notification_channel: channel,
        notification_source: source
    },
    alert: channel === "mobile" ? {
        title: "Notificações: envio ao celular sem confirmação",
        message: `O envio de ${source} não foi confirmado. O aviso pode não ter chegado ao celular. O que fazer: consulte os avisos no Home Assistant. Se persistir com internet estável, confira o serviço de notificações do aplicativo.`,
        severity: "critical",
        translations: { en: {
            title: "Notifications: mobile delivery unconfirmed",
            message: `The push requested by ${source} was not confirmed. It may not have reached the phone. What to do: check Home Assistant notifications. If this persists with stable internet, check the app notification service.`
        } }
    } : {
        title: `Falha no hub de notificações ${channel}`,
        message: `O hub ${channel} não conseguiu concluir uma entrega solicitada por ${source}. Verifique o Node-RED e a conexão com o Home Assistant.`
    },
    _notification_hub_no_observer: true
};

const original = msg._notification_hub_context;
if (original && Object.hasOwn(original, "payload")) msg.payload = original.payload;
if (original?.had_notification === true) msg.notification = original.notification;
else delete msg.notification;
delete msg._notification_hub_context;
delete msg._notification_hub_channel;
delete msg._notification_hub_recipient;
delete msg._notification_hub_target;
delete msg._notification_hub_failure_reason;
delete msg._notification_hub_formatted;
delete msg._notification_hub_language;
delete msg._notification_hub_prior_failure;
return [msg, observer];
