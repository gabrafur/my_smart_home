// Plain pt-BR text; layout and markers come from the hub (docs/NOTIFICACOES_PADRAO.md).
const s = msg.storage;
const fields = [];
const n = (v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
const use = `${s.used.toFixed(1)}%`;
const free = `${s.free.toFixed(1)} GiB livres`;
const cause = s.growth_cause_bytes === null ? "" : ` Causa provável: ${s.growth_cause} (+${(s.growth_cause_bytes / 1073741824).toFixed(1)} GiB em 24 h).`;
const day = s.growth24h === null ? "" : ` Variação: ${n(s.growth24h)} pp em 24 h.`;
let t;
if (s.alert_kind === "recovery") {
    t = ["resolved", "armazenamento normalizado", `O uso do disco voltou ao normal: ${use} usado (${free}).${day}`];
    fields.push("lastNotificationAt");
} else if (s.alert_kind === "capacity") {
    const c = s.severity === "critical";
    t = [c ? "critical" : "warning", `armazenamento ${c ? "crítico" : "em alerta"}`, `O disco está com ${use} usado (${free}).${day}${cause}`];
    fields.push("lastNotificationAt");
    if (s.accelerated) fields.push("lastTrendNotificationAt");
} else if (s.alert_kind === "trend") {
    const g = [[s.growth24h, "24 h"], [s.growth7d, "7 dias"]].filter(([v]) => v !== null).map(([v, p]) => `${n(v)} pp em ${p}`);
    t = ["warning", "armazenamento crescendo rápido", `O uso do disco cresceu ${g.join(" e ")}. Uso atual: ${use} (${free}).${cause} A limpeza segura foi solicitada automaticamente.`];
    fields.push("lastTrendNotificationAt");
} else return msg;
const payload = { title: `Raspberry Pi: ${t[1]}`, message: t[2], severity: t[0] };
msg.storage_alert = { storage_notification_kind: s.alert_kind, payload, notificationAck: { id: `${s.now}:${fields.join(",")}`, at: s.now, targets: fields.map((field) => ({ key: s.stateKey, field })) } };
return msg;
