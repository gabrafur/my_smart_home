// Validate the visible parameters. A rejected value keeps the last valid policy.
const LIMITS = {
    stale_hours: [6, 168],
    decrease_tolerance_km: [0, 50],
    decrease_confirm_minutes: [5, 240],
    statistics_confirm_minutes: [15, 720],
    inconsistent_confirm_minutes: [15, 720],
};
const DEFAULTS = {
    stale_hours: 24, decrease_tolerance_km: 5, decrease_confirm_minutes: 30,
    statistics_confirm_minutes: 60, inconsistent_confirm_minutes: 60,
    year_baseline_date: "", year_baseline_km: "",
};
const candidate = { ...DEFAULTS, ...(msg.payload ?? {}) };
const errors = [];
const policy = {};
for (const [name, [low, high]] of Object.entries(LIMITS)) {
    const value = Number(candidate[name]);
    if (!Number.isFinite(value) || value < low || value > high) errors.push(name);
    else policy[name] = value;
}
// Optional owner reading: YYYY-MM-DD (Brasília) and the odometer that day.
const date = String(candidate.year_baseline_date ?? "").trim();
const km = String(candidate.year_baseline_km ?? "").trim();
if (date || km) {
    const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Number(km)) && Number(km) > 0;
    if (!valid) errors.push("year_baseline");
    else Object.assign(policy, { year_baseline_date: date, year_baseline_km: Number(km) });
}
if (errors.length) {
    node.status({ fill: "yellow", shape: "ring", text: "rejeitado: " + errors.join(", ") });
    node.warn("vehicle_mileage_policy_rejected " + errors.join(","));
    return null;
}
flow.set("vehicle_mileage_policy_v1", { ...policy, stored_at: Date.now() }, "persistent");
node.status({ fill: "green", shape: "dot", text: "parâmetros válidos" });
return null;
