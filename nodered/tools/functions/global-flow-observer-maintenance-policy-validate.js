// Maintenance context parameters; an invalid value preserves the last valid policy.
const DEFAULTS = {
    maintenance_settle_minutes: 10,
    maintenance_max_minutes: 180,
    maintenance_facts_max_age_seconds: 120,
    quiet_start_hour: 22,
    morning_release_hour: 7
};
const LIMITS = {
    maintenance_settle_minutes: [0, 60],
    maintenance_max_minutes: [30, 360],
    maintenance_facts_max_age_seconds: [60, 600],
    quiet_start_hour: [18, 23],
    morning_release_hour: [5, 11]
};
const topic = String(msg.topic ?? "");
const value = Number(msg.payload);
const bounds = LIMITS[topic];
if (!bounds || !Number.isInteger(value) || value < bounds[0] || value > bounds[1]) {
    msg.maintenance_policy_rejection = { parameter: topic || null,
        rejected_value: msg.payload, limits: bounds ?? null, preserved: true };
    return [null, msg];
}
const previous = flow.get("maintenance_window_policy_v1", "persistent");
msg.maintenance_policy_candidate = {
    ...DEFAULTS,
    ...(previous?.version === 1 && previous?.complete === true ? previous : {}),
    [topic]: value,
    version: 1,
    owner: "node_red",
    complete: true,
    updated_at: Date.now()
};
return [msg, null];
