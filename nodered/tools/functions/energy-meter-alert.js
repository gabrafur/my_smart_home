// One alert per frozen counter and one closing, through the global observer.
const p = msg.payload ?? {};
if (p.test_mode !== false || !p.transition) return null;
const open = p.transition === "open";
const when = (locale) => new Date(p.last_report_at).toLocaleString(locale, {
    timeZone: env.get("TZ") || "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
const alert = {
    audience: "owner", severity: open ? "warning" : "resolved",
    title: open ? "Energia: medidor parado" : "Energia: medidor voltou a contar",
    message: open ? `O contador de energia não avança desde ${when("pt-BR")}, embora o medidor apareça conectado. O consumo da casa deixa de ser registrado. O que fazer: abra o medidor no aplicativo Tuya e veja se os valores mudam; confira também o Wi-Fi dele.`
        : "O contador voltou a avançar e o consumo está sendo registrado.",
    translations: { en: {
        title: open ? "Energy: meter stopped" : "Energy: meter counting again",
        message: open ? `The energy counter has not advanced since ${when("en-US")}, although the meter appears connected. House consumption is not being recorded. What to do: open the meter in the Tuya app and see whether its values change; also check its Wi-Fi.`
            : "The counter is advancing again and consumption is being recorded.",
    } },
};
return { _global_observer_test: false, observer_alert: alert, alert, payload: {
    test_mode: false, observer_kind: "domain_alert", incident_key: "house_energy_meter_frozen",
    flow_id: "energy_meter_tab", source_id: "energy_meter_check", reason: open ? "counter_frozen" : "closed",
    severity: alert.severity, mobile_notification: open,
    persistent_notification_operation: open ? "create" : "dismiss",
} };
