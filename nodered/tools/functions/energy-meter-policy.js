// Validate the visible parameters. A rejected value keeps the last valid policy.
const LIMITS = { max_gap_min: [20, 120], frozen_min: [60, 1440], window_min: [30, 180], max_kw: [5, 150] };
const DEFAULTS = { max_gap_min: 45, frozen_min: 180, window_min: 60, max_kw: 75 };
const candidate = { ...DEFAULTS, ...(msg.payload ?? {}) };
const errors = [];
const policy = {};
for (const [name, [low, high]] of Object.entries(LIMITS)) {
    const value = Number(candidate[name]);
    if (!Number.isFinite(value) || value < low || value > high) errors.push(name);
    else policy[name] = value;
}
if (!errors.length && policy.frozen_min <= policy.max_gap_min) errors.push("frozen_min");
if (errors.length) {
    node.status({ fill: "yellow", shape: "ring", text: "rejeitado: " + errors.join(", ") });
    node.warn("energy_meter_policy_rejected " + errors.join(","));
    return null;
}
flow.set("energy_meter_policy_v1", policy, "persistent");
node.status({ fill: "green", shape: "dot", text: "parâmetros válidos" });
return null;
