// The observer runs independently of the monitored tab. Compare receipts
// before sending another passive probe through the car's read/decision path.
const test = msg.test_mode === true;
if (!test && msg.test_mode !== false) return null;
const key = "vehicle_lock_reminder_incident";
const store = test ? "memoryOnly" : "persistent";
if (test && msg.scenario === "reset") {
    flow.set(key, null, store);
    return null;
}
const now = test ? Date.parse("2026-08-03T03:15:00Z") : Date.now();
const [day, time] = new Intl.DateTimeFormat("sv-SE", {
    timeZone: env.get("TZ") || "America/Sao_Paulo", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(now).split(" ");
const active = time >= msg.start || time < msg.end;
const night = time >= msg.start ? day
    : new Date(Date.parse(day + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);
const scheduled = test ? night : global.get("vehicle_lock_schedule_night", "persistent");
const last = test ? (msg.scenario === "stall" ? 0 : now)
    : global.get("vehicle_lock_last_probe", "persistent");
const due = active && (time < msg.end || time >= msg.deadline);
const reason = scheduled !== night ? "schedule_missing" : "probe_missing";
const missing = due && (scheduled !== night || !Number.isFinite(last) || last > now || now - last > msg.limit_ms);
const open = flow.get(key, store);
const probe = active && !test ? { reminder_event: "probe", test_mode: false } : null;
if (missing === Boolean(open)) return [probe, null];
flow.set(key, missing ? { night, reason } : null, store);

const cause = reason === "schedule_missing"
    ? ["A verificação das 21h30 não foi confirmada.", "The 21:30 check was not confirmed."]
    : ["O fluxo deixou de responder às verificações.", "The flow stopped answering checks."];
const alert = {
    audience: "owner", severity: missing ? "critical" : "resolved",
    title: missing ? "Carro: lembrete sem resposta" : "Carro: alerta do lembrete encerrado",
    message: missing ? cause[0] + " Você pode ficar sem o aviso de portas destravadas. O que fazer: confira as travas e a aba lembrete_travar_carro no Node-RED."
        : "A verificação voltou a responder ou a janela noturna terminou.",
    translations: { en: {
        title: missing ? "Car: lock reminder unresponsive" : "Car: lock reminder alert closed",
        message: missing ? cause[1] + " You may miss the unlocked door reminder. What to do: check the locks and the lembrete_travar_carro tab in Node-RED."
            : "The check responded again or the overnight window ended.",
    } },
};
return [probe, {
    _global_observer_test: test, observer_alert: alert, alert,
    payload: {
        test_mode: test, observer_kind: "domain_alert", incident_key: "vehicle_lock_reminder",
        flow_id: "vehicle_lock_reminder_tab", source_id: "vehicle_lock_reminder_watch",
        reason: missing ? reason : "closed", severity: alert.severity,
        mobile_notification: missing, persistent_notification_operation: missing ? "create" : "dismiss",
    },
}];
