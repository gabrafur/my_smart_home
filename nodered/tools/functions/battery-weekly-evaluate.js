// Owner backlog F8 (17/11/2026; "Resolva os demais pontos" 11/12/2026): one weekly push lists the fixed
// batteries of the house and the car that need attention, instead of finding out only after a device dies
// (the IR controller died without notice in November). The list mirrors the Baterias view of the Sistema
// dashboard; phones stay out on purpose because they charge every day. Nothing to report means no push.
const LOW_PERCENT = 25;
const DEVICES = [
    { key: "gate_button", name: "Botão do portão", kind: "percent", reportMissing: true },
    { key: "ir_controller", name: "Controlador IR", kind: "percent", reportMissing: true },
    { key: "vacuum", name: "Aspirador", kind: "percent", reportMissing: true },
    // The car's cloud readings go unavailable while it sleeps; only a real reading can need attention.
    { key: "car_12v", name: "Bateria 12 V do carro", kind: "percent", reportMissing: false },
    { key: "car_key", name: "Chave presencial do carro", kind: "warning", reportMissing: false },
];
const testMode = msg.test_mode === true;
const weekKey = testMode ? "battery_weekly_last_week__test" : "battery_weekly_last_week";
const load = () => (testMode ? flow.get(weekKey) : flow.get(weekKey, "persistent"));
const save = (value) => (testMode ? flow.set(weekKey, value) : flow.set(weekKey, value, "persistent"));
const prefix = testMode ? "TESTE: " : "";

if (testMode && msg.battery_weekly_reset === true) {
    save(undefined);
    node.status({ fill: "blue", shape: "dot", text: "TESTE: semana zerada" });
    return null;
}

// ISO week of the run (Sunday 10:00 in America/Sao_Paulo is still Sunday in UTC): one push per week.
const now = new Date();
const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
const yearStart = new Date(Date.UTC(day.getUTCFullYear(), 0, 1));
const week = day.getUTCFullYear() + "-W" + String(Math.ceil(((day - yearStart) / 86400000 + 1) / 7)).padStart(2, "0");

const readings = msg.battery_readings && typeof msg.battery_readings === "object" ? msg.battery_readings : {};
const since = (entity) => {
    const at = Date.parse(entity?.last_changed);
    if (!Number.isFinite(at)) return "";
    return " desde " + new Date(at).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });
};
const issues = [];
for (const device of DEVICES) {
    const entity = readings[device.key];
    const state = typeof entity?.state === "string" ? entity.state : "";
    const missing = ["", "unknown", "unavailable"].includes(state);
    if (device.kind === "warning") {
        if (state === "on") issues.push(device.name + ": bateria fraca");
        else if (missing && device.reportMissing) issues.push(device.name + ": sem leitura" + since(entity));
        continue;
    }
    const level = missing ? NaN : Number(state);
    if (!Number.isFinite(level)) {
        if (device.reportMissing) issues.push(device.name + ": sem leitura" + since(entity));
    } else if (level < LOW_PERCENT) {
        issues.push(device.name + ": " + Math.floor(level) + "%");
    }
}

if (!issues.length) {
    node.status({ fill: "green", shape: "dot", text: prefix + "baterias em dia (" + week + ")" });
    return null;
}
if (load() === week) {
    node.status({ fill: "grey", shape: "ring", text: prefix + "já avisado em " + week });
    return null;
}
save(week);
msg._battery_weekly = { test_mode: testMode, week, issues: issues.length };
msg.payload = (testMode ? "[TESTE] " : "") + "Precisam de atenção: " + issues.join("; ") +
    ". Detalhes na aba Baterias do painel Sistema.";
msg.notification = {
    source: "aviso_semanal_baterias",
    recipients: ["resident_primary"],
    profile: "simple",
    title: (testMode ? "TESTE — " : "") + "Baterias da semana",
    test_mode: testMode,
};
node.status({ fill: "yellow", shape: "dot", text: prefix + issues.length + " bateria(s) para conferir" });
return msg;
