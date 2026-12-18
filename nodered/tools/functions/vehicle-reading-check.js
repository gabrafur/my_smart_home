// Cross-check one car report before any indicator uses it: the odometer
// against the time elapsed, the fuel gauge against the distance driven and
// the provider range against the fuel. A value that does not fit the others
// is held; the last coherent value stays published until several reports
// over time confirm the new one. One definition for every consumer.
const test = msg.test_mode === true;
if (!test && msg.test_mode !== false) return null;
const store = test ? "memoryOnly" : "persistent";
const key = test ? "vehicle_reading_test_state_v1" : "vehicle_reading_state_v1";
if (test && msg.reading_event === "reset") {
    for (const name of [key, "vehicle_reading_test_last_dry_run"]) flow.set(name, null, "memoryOnly");
    node.status({ fill: "blue", shape: "ring", text: "TESTE: estado sintético limpo" });
    return null;
}
const now = test ? Number(msg.reading_now) : Date.now();
if (!Number.isFinite(now)) return null;
const p = { drop_points: 10, min_km_per_point: 1.5, max_speed_kmh: 160, odometer_tolerance_km: 5,
    min_km_per_liter: 3, max_km_per_liter: 20, ratio_tolerance: 1.6, confirm_minutes: 45, confirm_reports: 3,
    ...(flow.get("vehicle_reading_policy_v1", "persistent") ?? {}) };
const TANK_L = 50; // nominal tank of the car, in litres
const raw = msg.reading_raw ?? {};
const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const odometer = num(raw.odometer);
const fuelRaw = num(raw.fuel);
const fuel = fuelRaw !== null && fuelRaw >= 0 && fuelRaw <= 100 ? fuelRaw : null;
const range = num(raw.range) !== null && num(raw.range) >= 0 ? num(raw.range) : null;
const parsed = typeof raw.reported_at === "number" ? raw.reported_at : Date.parse(raw.reported_at);
const reported = Number.isFinite(parsed) ? parsed : now;
const state = flow.get(key, store) ?? { accepted: {}, held: {} };
const acc = state.accepted;
const held = state.held;
const results = {};

// The owner can accept the current readings at once ("Aceitar leituras atuais").
const force = msg.reading_event === "accept_current";

// Coherent → accept now. Otherwise hold, and accept only when the same new
// value is seen in confirm_reports distinct reports over confirm_minutes.
const decide = (field, value, verdict, agree, accept) => {
    if (value === null) { results[field] = "missing"; return; }
    if (verdict === "ok" || force) { accept(value); delete held[field]; results[field] = force ? "accepted" : "ok"; return; }
    let entry = held[field];
    if (!entry || !agree(entry.value, value)) entry = { since: reported, reports: [] };
    if (!entry.reports.includes(reported)) entry.reports = [...entry.reports, reported].slice(-10);
    Object.assign(entry, { value, reason: verdict });
    held[field] = entry;
    if (entry.reports.length >= p.confirm_reports && reported - entry.since >= p.confirm_minutes * 60_000) {
        accept(value);
        delete held[field];
        results[field] = "confirmed";
        return;
    }
    results[field] = "held";
};

// 1. Odometer: never backwards beyond the tolerance, never faster than the car can go.
let verdict = "ok";
if (odometer !== null && acc.odometer !== undefined) {
    const hours = Math.max(0, reported - acc.odometer_at) / 3_600_000;
    if (odometer < acc.odometer - p.odometer_tolerance_km) verdict = "odometer_decrease";
    else if (odometer > acc.odometer + p.odometer_tolerance_km + p.max_speed_kmh * hours) verdict = "odometer_jump";
}
decide("odometer", odometer, verdict, (a, b) => Math.abs(a - b) <= p.odometer_tolerance_km, (value) => {
    const confirmed = verdict !== "ok" || force;
    acc.odometer = confirmed || acc.odometer === undefined ? value : Math.max(acc.odometer, value);
    acc.odometer_at = reported;
});

// 2. Fuel: a large drop needs the distance to burn it; a refill needs a range that rose with it.
verdict = "ok";
if (fuel !== null && acc.fuel !== undefined) {
    const drop = acc.fuel - fuel;
    const driven = (acc.odometer ?? 0) - (acc.fuel_odometer ?? acc.odometer ?? 0);
    if (drop >= p.drop_points && driven < p.min_km_per_point * drop) verdict = "fuel_drop_without_distance";
    else if (-drop >= p.drop_points) {
        const ratio = range !== null && fuel >= 5 ? range / fuel : null;
        if (ratio === null || !acc.ratio) verdict = "refill_unconfirmed";
        else if (ratio / acc.ratio > p.ratio_tolerance || acc.ratio / ratio > p.ratio_tolerance) verdict = "fuel_range_mismatch";
    }
}
decide("fuel", fuel, verdict, (a, b) => Math.abs(a - b) <= 3, (value) => {
    if (value !== acc.fuel) acc.fuel_odometer = acc.odometer;
    acc.fuel = value;
});

// 3. Provider range: inside the physical band for the accepted fuel and near the usual km per point.
verdict = "ok";
if (range !== null && acc.fuel !== undefined) {
    const liters = TANK_L * acc.fuel / 100;
    const low = acc.fuel < 10 ? 0 : liters * p.min_km_per_liter;
    if (range < low || range > liters * p.max_km_per_liter + 30) verdict = "range_out_of_band";
    else if (acc.ratio && acc.fuel >= 10) {
        const ratio = range / acc.fuel;
        if (ratio / acc.ratio > p.ratio_tolerance || acc.ratio / ratio > p.ratio_tolerance) verdict = "range_ratio_jump";
    }
}
decide("range", range, verdict, (a, b) => Math.abs(a - b) <= Math.max(10, 0.15 * Math.max(a, b)), (value) => {
    acc.range = value;
    if (acc.fuel !== undefined && acc.fuel >= 5) acc.ratio = value / acc.fuel;
});

const reasons = Object.entries(held).map(([field, entry]) => `${field}:${entry.reason}`);
const status = acc.odometer === undefined && acc.fuel === undefined ? "waiting" : reasons.length ? "holding" : "ok";
flow.set(key, JSON.parse(JSON.stringify(state)), store);
const iso = (t) => (Number.isFinite(t) ? new Date(t).toISOString() : null);
msg.payload = {
    test_mode: test, status, reason: reasons[0] ?? status,
    fuel_level: acc.fuel ?? null, driving_range: acc.range ?? null,
    odometer: acc.odometer === undefined ? null : Math.round(acc.odometer * 10) / 10,
    held: Object.fromEntries(Object.entries(held).map(([field, entry]) => [field, {
        value: entry.value, reason: entry.reason, since: iso(entry.since), reports: entry.reports.length }])),
    held_fields: Object.keys(held).join(", ") || "none",
    results, raw: { odometer, fuel: fuelRaw, range: num(raw.range) },
    reported_at: iso(reported), checked_at: iso(now),
};
node.status({ fill: status === "ok" ? "green" : status === "holding" ? "yellow" : "grey", shape: test ? "ring" : "dot",
    text: `${test ? "TESTE " : ""}${status}${reasons.length ? ": " + reasons.join(", ") : ""}` });
return msg;
