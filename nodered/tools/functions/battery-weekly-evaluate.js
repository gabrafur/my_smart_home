const LOW_PERCENT = 25;
const DEVICES = [
    { key: "gate_button", reportMissing: true },
    { key: "ir_controller", reportMissing: true },
    { key: "vacuum", reportMissing: true },
    { key: "car_12v", reportMissing: false },
    { key: "car_key", kind: "warning", reportMissing: false },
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
    return new Date(at).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });
};
const issues = [];
for (const device of DEVICES) {
    const entity = readings[device.key];
    const state = typeof entity?.state === "string" ? entity.state : "";
    const missing = ["", "unknown", "unavailable"].includes(state);
    if (device.kind === "warning") {
        if (state === "on") issues.push({ key: device.key, kind: "warning" });
        else if (missing && device.reportMissing) issues.push({ key: device.key, kind: "missing", since: since(entity) });
        continue;
    }
    const level = missing ? NaN : Number(state);
    if (!Number.isFinite(level)) {
        if (device.reportMissing) issues.push({ key: device.key, kind: "missing", since: since(entity) });
    } else if (level < LOW_PERCENT) {
        issues.push({ key: device.key, kind: "low", percent: Math.floor(level) });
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
msg._battery_weekly_issues = issues;
node.status({ fill: "yellow", shape: "dot", text: prefix + issues.length + " bateria(s) para conferir" });
return msg;
