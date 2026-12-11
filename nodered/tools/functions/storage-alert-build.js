const s = msg.storage;
const kind = s.alert_kind;
if (!kind || kind === "none") return msg;
const n = (v) => (v >= 0 ? "+" : "") + v.toFixed(1);
const use = `${s.used.toFixed(1)}%`;
const free = s.free.toFixed(1) + " GiB";
const day = s.growth24h === null ? "" : n(s.growth24h) + " pp";
const cause = s.growth_cause_bytes === null ? "" : ` (+${(s.growth_cause_bytes / 1073741824).toFixed(1)} GiB`;
const c = s.severity === "critical";
const growth = (week, link) => [[s.growth24h, "24 h"], [s.growth7d, week]]
    .filter(([v]) => v !== null).map(([v, p]) => `${n(v)} pp ${link} ${p}`);
const pt = [`${free} livres).`, day ? ` Variação: ${day} em 24 h.` : "",
    cause ? ` Causa provável: ${s.growth_cause}${cause} em 24 h).` : ""];
const en = [`${free} free).`, day ? ` Change: ${day} in 24 h.` : "",
    cause ? ` Likely cause: ${s.growth_cause === "nao identificado" ? "unknown" : s.growth_cause}${cause} in 24 h).` : ""];
const [level, title, message, titleEn, messageEn] = {
    recovery: ["resolved", "armazenamento normalizado",
        `O uso do disco voltou ao normal: ${use} usado (${pt[0]}${pt[1]}`,
        "normal disk usage", `Disk usage normal: ${use} used (${en[0]}${en[1]}`],
    capacity: [c ? "critical" : "warning", `armazenamento ${c ? "crítico" : "em alerta"}`,
        `O disco está com ${use} usado (${pt[0]}${pt[1]}${pt[2]}`,
        `disk use ${c ? "critical" : "high"}`, `Disk usage: ${use} (${en[0]}${en[1]}${en[2]}`],
    trend: ["warning", "armazenamento crescendo rápido",
        `O uso do disco cresceu ${growth("7 dias", "em").join(" e ")}. Uso atual: ${use} (${pt[0]}${pt[2]} A limpeza segura foi solicitada automaticamente.`,
        "disk usage rising", `${growth("7 days", "in").join(" and ")} growth. Now ${use} (${en[0]}${en[2]} Safe cleanup was requested.`]
}[kind];
const prefix = "Raspberry Pi: ";
s.alert_payload = { title: prefix + title, message, severity: level,
    translations: { en: { title: prefix + titleEn, message: messageEn } } };
return msg;
