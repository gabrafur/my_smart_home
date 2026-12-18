// Validate the visible parameters. A rejected value keeps the last valid policy.
const LIMITS = {
    drop_points: [5, 50],
    min_km_per_point: [0.5, 5],
    max_speed_kmh: [80, 300],
    odometer_tolerance_km: [0, 50],
    min_km_per_liter: [1, 10],
    max_km_per_liter: [10, 40],
    ratio_tolerance: [1.1, 3],
    confirm_minutes: [15, 240],
    confirm_reports: [2, 10],
};
const DEFAULTS = {
    drop_points: 10, min_km_per_point: 1.5, max_speed_kmh: 160, odometer_tolerance_km: 5,
    min_km_per_liter: 3, max_km_per_liter: 20, ratio_tolerance: 1.6,
    confirm_minutes: 45, confirm_reports: 3,
};
const candidate = { ...DEFAULTS, ...(msg.payload ?? {}) };
const errors = [];
const policy = {};
for (const [name, [low, high]] of Object.entries(LIMITS)) {
    const value = Number(candidate[name]);
    if (!Number.isFinite(value) || value < low || value > high) errors.push(name);
    else policy[name] = value;
}
if (!errors.length && policy.min_km_per_liter >= policy.max_km_per_liter) errors.push("km_per_liter_band");
if (errors.length) {
    node.status({ fill: "yellow", shape: "ring", text: "rejeitado: " + errors.join(", ") });
    node.warn("vehicle_reading_policy_rejected " + errors.join(","));
    return null;
}
flow.set("vehicle_reading_policy_v1", { ...policy, stored_at: Date.now() }, "persistent");
node.status({ fill: "green", shape: "dot", text: "parâmetros válidos" });
return null;
