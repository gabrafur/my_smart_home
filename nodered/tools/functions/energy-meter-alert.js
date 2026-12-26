// One alert per frozen counter and one closing, through the global observer.
const p = msg.payload ?? {};
if (p.test_mode !== false || !p.transition) return null;
const open = p.transition === "open";
const when = (locale) => new Date(p.last_report_at).toLocaleString(locale, {
    timeZone: env.get("TZ") || "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
const alert = {
    audience: "owner", severity: open ? "warning" : "resolved",
    title: open ? "Energia: medidor parado" : "Energia: medidor voltou a contar",
    message: open ? `O Home Assistant não observa avanço do contador de energia desde ${when("pt-BR")}, embora o medidor apareça conectado. O que fazer: abra o medidor no aplicativo Tuya e veja se os valores mudam; confira também o Wi-Fi dele.`
        : "O contador de energia voltou a avançar.",
    translations: { en: {
        title: open ? "Energy: meter stopped" : "Energy: meter counting again",
        message: open ? `Home Assistant has seen no advance of the energy counter since ${when("en-US")}, although the meter appears connected. What to do: open the meter in the Tuya app and see whether its values change; also check its Wi-Fi.`
            : "The energy counter is advancing again.",
    } },
};
return { _global_observer_test: false, observer_alert: alert, alert, payload: {
    test_mode: false, observer_kind: "domain_alert", incident_key: "house_energy_meter_frozen",
    flow_id: "energy_meter_tab", source_id: "energy_meter_check", reason: open ? "counter_frozen" : "closed",
    severity: alert.severity, mobile_notification: open,
    persistent_notification_operation: open ? "create" : "dismiss",
} };
