// One reading of the odometer and of the car's own report time. Keeps the
// highest reading, the latest valid report and, per month boundary, the
// highest reading reported before it. Periods use Brasília local time.
const test = msg.test_mode === true;
if (!test && msg.test_mode !== false) return null;
const store = test ? "memoryOnly" : "persistent";
const key = test ? "vehicle_mileage_test_state_v1" : "vehicle_mileage_state_v1";
if (test && msg.mileage_event === "reset") {
    for (const name of [key, "vehicle_mileage_test_incident_v1", "vehicle_mileage_test_stats_v1",
        "vehicle_mileage_test_last_dry_run"]) flow.set(name, null, "memoryOnly");
    node.status({ fill: "blue", shape: "ring", text: "TESTE: estado sintético limpo" });
    return null;
}
const now = test ? Number(msg.mileage_now) : Date.now();
if (!Number.isFinite(now)) return null;
const policy = { stale_hours: 24, decrease_tolerance_km: 5, decrease_confirm_minutes: 30,
    statistics_confirm_minutes: 60, inconsistent_confirm_minutes: 60,
    ...(flow.get("vehicle_mileage_policy_v1", "persistent") ?? {}) };
const tz = env.get("TZ") || "America/Sao_Paulo";
const parts = (t) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric",
        month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
        .formatToParts(t).map(({ type, value }) => [type, Number(value)]));
    return p;
};
// Epoch of local midnight; two passes settle any offset change.
const midnight = (y, m, d) => {
    let t = Date.UTC(y, m - 1, d);
    for (let i = 0; i < 2; i += 1) {
        const p = parts(t);
        t -= Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Date.UTC(y, m - 1, d);
    }
    return t;
};
const shift = (y, m, delta) => {
    const index = y * 12 + (m - 1) + delta;
    return [Math.floor(index / 12), (index % 12) + 1];
};
const monthKey = (y, m) => `${y}-${String(m).padStart(2, "0")}`;
const local = parts(now);
const [py, pm] = shift(local.year, local.month, -1);
const [ny, nm] = shift(local.year, local.month, 1);
const periods = {
    tz, month_key: monthKey(local.year, local.month), previous_key: monthKey(py, pm),
    year_key: monthKey(local.year, 1), year: local.year,
    year_start: midnight(local.year, 1, 1), previous_start: midnight(py, pm, 1),
    month_start: midnight(local.year, local.month, 1), next_start: midnight(ny, nm, 1),
};

const state = flow.get(key, store) ?? {};
state.version = 1;
state.before ??= {};
state.first_seen_at ??= now;
const raw = msg.mileage_raw ?? {};
const value = Number(raw.odometer);
const at = typeof raw.reported_at === "number" ? raw.reported_at : Date.parse(raw.reported_at);
const futureLimit = now + 5 * 60_000;
let kind = "invalid";
if (Number.isFinite(value) && value > 0 && Number.isFinite(at) && at > 0 && at <= futureLimit) {
    const highest = state.highest?.value;
    if (msg.mileage_event === "accept_current") {
        // Explicit owner action: the current reading becomes the new reference.
        state.highest = { value, at };
        state.decrease = null;
        for (const [boundary, entry] of Object.entries(state.before)) {
            if (entry.value > value) delete state.before[boundary];
        }
        kind = "accepted";
    } else if (Number.isFinite(highest) && value < highest - policy.decrease_tolerance_km) {
        state.decrease = state.decrease ?? { since: now };
        Object.assign(state.decrease, { value, at, highest });
        kind = "decrease";
    } else {
        state.decrease = null;
        if (!Number.isFinite(highest) || value > highest) state.highest = { value, at };
        const p = parts(at);
        const [by, bm] = shift(p.year, p.month, 1);
        const boundary = monthKey(by, bm);
        const previous = state.before[boundary];
        if (!previous || value > previous.value || (value === previous.value && at > previous.at)) {
            state.before[boundary] = { value, at };
        }
        kind = Number.isFinite(highest) && value < highest ? "small_drop_ignored" : "valid";
    }
    if (kind !== "decrease" && (!Number.isFinite(state.latest_report_at) || at > state.latest_report_at)) {
        state.latest_report_at = at;
    }
}
const keep = Object.keys(state.before).sort().slice(-15);
state.before = Object.fromEntries(keep.map((boundary) => [boundary, state.before[boundary]]));
state.updated_at = now;
flow.set(key, state, store);
msg.mileage = { now, test, policy, periods, reading_kind: kind, state: JSON.parse(JSON.stringify(state)) };
node.status({ fill: kind === "valid" ? "green" : "yellow", shape: "dot", text: (test ? "TESTE " : "") + kind });
return msg;
